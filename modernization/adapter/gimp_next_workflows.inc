/* SPDX-License-Identifier: GPL-3.0-or-later */
static gboolean
duplicate_document (Request *r)
{
  HistorySource *source = history_source_find (r->doc, get_string (r->args, "snapshotId"));
  g_autofree gchar *name = NULL;
  GimpImage *copy;

  if (! source && json_object_has_member (r->args, "snapshotId"))
    return fail (r, "INVALID_TARGET", "Snapshot no longer exists", "snapshotId");
  name = g_strdup_printf ("%s copy", source ? source->name : r->doc->name);
  copy = duplicate_with_comps (source ? source->image : r->doc->image);

  if (! copy) return fail (r, "FAILED", "Could not duplicate document", "document");
  return register_document (r, copy, name, FALSE, FALSE);
}

static gboolean
copy_layers_between_documents (Request *r)
{
  const gchar *id = get_string (r->args, "sourceDocument");
  Document *source = id ? g_hash_table_lookup (r->worker->documents, id) : NULL;
  GimpImage *image = r->doc->image;
  gint64 incarnation, revision;
  Request from = *r;
  GimpLayer *primary;
  guint primary_index = 0;
  g_autoptr (GHashTable) uids = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, g_free);
  g_autoptr (GPtrArray) layers = NULL;
  g_autoptr (GPtrArray) copies = g_ptr_array_new_with_free_func (g_object_unref);

  if (! source || source == r->doc ||
      ! get_int (r->args, "sourceIncarnation", &incarnation) || incarnation < 1 ||
      (guint64) incarnation != source->incarnation)
    return fail (r, "INVALID_TARGET", "Source document is unavailable", "sourceDocument");
  if (! get_int (r->args, "sourceRevision", &revision) || revision < 0 || (guint64) revision != source->revision)
    return fail (r, "STALE_REVISION", "Source document changed", "sourceRevision");
  if (source->interaction || (source->mode_preview_baselines && g_hash_table_size (source->mode_preview_baselines)))
    return fail (r, "BUSY_INTERACTION", "Finish editing the source document first", "sourceDocument");
  from.doc = source;
  layers = resolve_target_layers (&from, NULL, TRUE);
  if (! layers) { r->error = from.error; return FALSE; }
  primary = g_ptr_array_index (layers, 0);
  /* Rendered style companions live immediately above their owners. Include
   * them even if the user selected only the editable source layer. */
  for (guint i = 0; i < layers->len; i++)
    {
      GimpLayer *layer = g_ptr_array_index (layers, i);
      const gchar *uid = parasite_string (GIMP_ITEM (layer), LAYER_UID_PARASITE_NAME);
      GimpLayer *fx = uid ? find_fx_companion (gimp_image_get_layers (source->image), uid, TRUE) : NULL;
      if (fx && ! g_ptr_array_find (layers, fx, NULL) && ! layer_has_ancestor_in_array (fx, layers))
        {
          g_ptr_array_insert (layers, i, fx);
          i++;
        }
    }
  g_ptr_array_find (layers, primary, &primary_index);
  for (guint i = 0; i < layers->len; i++)
    {
      GimpItem *item = g_ptr_array_index (layers, i);
      GimpItem *copy = gimp_item_convert (item, image, G_TYPE_FROM_INSTANCE (item));
      if (! copy) return fail (r, "FAILED", "Could not convert layer", "layerIds");
      gimp_object_set_name (GIMP_OBJECT (copy), gimp_object_get_name (item));
      g_ptr_array_add (copies, g_object_ref_sink (copy));
    }
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Copy layers from document");
  for (guint i = 0; i < copies->len; i++)
    {
      GimpLayer *copy = g_ptr_array_index (copies, i);
      if (! gimp_image_add_layer (image, copy, NULL, i, TRUE))
        {
          gimp_image_undo_group_end (image);
          if (i) replay_history_step (image, FALSE);
          return fail (r, "FAILED", "Could not insert copied layer", "layerIds");
        }
      gimp_drawable_enable_resize_undo (GIMP_DRAWABLE (copy));
      gimp_next_push_duplicated_filters (image, copy);
    }
  nc_cache_copy_referenced (source->image, image, TRUE);
  for (guint pass = 0; pass < 2; pass++)
    for (guint i = 0; i < copies->len; i++)
      remap_item_uids (g_ptr_array_index (copies, i), uids, pass != 0);
  gimp_image_undo_group_end (image);
  set_id (r->data, "layerId", "layer", gimp_item_get_id (g_ptr_array_index (copies, primary_index)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
change_color_table (Request *r)
{
  GimpImage *image = r->doc->image;
  JsonNode *node = json_object_get_member (r->args, "colors");
  JsonArray *colors = node && JSON_NODE_HOLDS_ARRAY (node) ? json_node_get_array (node) : NULL;
  guint count = colors ? json_array_get_length (colors) : 0;
  g_autoptr (JsonArray) before = NULL;
  gboolean changed = FALSE;

  if (gimp_image_get_base_type (image) != GIMP_INDEXED || ! count ||
      count != (guint) gimp_palette_get_n_colors (gimp_image_get_colormap_palette (image)))
    return invalid (r, "colors");
  for (guint i = 0; i < count; i++)
    if (! valid_hex (array_string (colors, i))) return invalid (r, "colors");
  before = indexed_colors (image);
  for (guint i = 0; i < count; i++)
    if (g_ascii_strcasecmp (array_string (colors, i), array_string (before, i)))
      {
        GeglColor *color = gegl_color_new (array_string (colors, i));
        if (! changed) gimp_image_undo_push_image_colormap (image, "Edit Color Table");
        changed = TRUE;
        gimp_image_set_colormap_entry (image, i, color, FALSE);
        g_object_unref (color);
      }
  if (changed) r->doc->revision++;
  return TRUE;
}

static gboolean
trim_image (Request *r)
{
  GimpImage *image = r->doc->image;
  const gchar *mode = optional_string (r->args, "mode", "transparent");
  gboolean alpha = str_eq (mode, "transparent"), last = str_eq (mode, "bottom-right");
  gint w = gimp_image_get_width (image), h = gimp_image_get_height (image);
  gint left = w, top = h, right = -1, bottom = -1;
  guchar corner[4];
  g_autofree guchar *rows = g_malloc_n (w, 4 * MIN (32, h));

  if (! alpha && ! last && ! str_eq (mode, "top-left")) return invalid (r, "mode");
  if (! alpha)
    gimp_next_projection_read_rgba8 (image, GEGL_RECTANGLE (last ? w-1 : 0, last ? h-1 : 0, 1, 1), corner, 4);
  for (gint y = 0; y < h; y += 32)
    {
      gint size = MIN (32, h-y);
      gimp_next_projection_read_rgba8 (image, GEGL_RECTANGLE (0, y, w, size), rows, w*4);
      for (gint row = 0; row < size; row++)
        for (gint x = 0; x < w; x++)
          {
            const guchar *pixel = rows + 4 * (row*w + x);
            if (alpha ? pixel[3] == 0 : ! memcmp (pixel, corner, 4)) continue;
            left = MIN (x, left);
            top = MIN (y+row, top);
            right = MAX (x, right);
            bottom = MAX (y+row, bottom);
          }
    }
  if (right < left || (left == 0 && top == 0 && right == w-1 && bottom == h-1))
    return fail (r, "INVALID_ARGUMENT", "There is no matching border to trim", "mode");
  gimp_image_crop (image, gimp_get_user_context (image->gimp), GIMP_FILL_TRANSPARENT,
                   left, top, right-left+1, bottom-top+1, FALSE);
  r->doc->revision++;
  return TRUE;
}
