/* SPDX-License-Identifier: GPL-3.0-or-later
 * The mask is layer-local. A contents tab edits ordinary grayscale pixels.
 * The stack blends once against the unfiltered source, independently of the
 * layer mask, the canvas selection, and individual filter opacities. */
static gboolean
filter_mask_command (Request *r)
{
  GimpLayer *layer = lookup_layer (r, "layerId");
  GimpImage *image = r->doc->image;
  GimpItem *item = GIMP_ITEM (layer);
  const gchar *action = get_string (r->args, "action");
  const gchar *version;
  const guint8 *current;
  g_autofree guint8 *data = NULL;
  g_autofree guint8 *scaled = NULL;
  g_autofree gchar *next = NULL;
  GimpParasite *p;
  guint32 header[2];
  guint mw = 0, mh = 0;
  gint w, h, x, y;
  gsize count;
  Document *source = NULL;

  if (! layer) return FALSE;
  if (GIMP_IS_GROUP_LAYER (layer)) return invalid (r, "layerId");
  if (str_eq (r->command, "layer.gradientMap"))
    {
      g_autoptr (JsonObject) adj = snapshot_parasite_json (item, ADJUSTMENT_PARASITE_NAME);
      const gchar *a = get_string (r->args, "startColor");
      const gchar *b = get_string (r->args, "endColor");
      if (! adj || ! str_eq (get_string (adj, "kind"), "gradient-map")) return invalid (r, "layerId");
      if (! valid_hex (a) || ! valid_hex (b)) return invalid (r, "startColor");
      if (! g_ascii_strcasecmp (a, optional_string (adj, "startColor", "#000000")) &&
          ! g_ascii_strcasecmp (b, optional_string (adj, "endColor", "#ffffff")))
        return TRUE;
      json_object_set_string_member (adj, "startColor", a);
      json_object_set_string_member (adj, "endColor", b);
      attach_parasite_json (item, ADJUSTMENT_PARASITE_NAME, adj, TRUE);
      r->doc->revision++;
      return TRUE;
    }
  version = parasite_string (item, NC_FILTER_MASK_VERSION);
  if (json_object_has_member (r->args, "version") &&
      ! str_eq (get_string (r->args, "version"), version ? version : "none"))
    return fail (r, "STALE_REVISION", "The filter mask has changed. Reopen it before editing.", "version");
  w = gimp_item_get_width (item);
  h = gimp_item_get_height (item);
  gimp_item_get_offset (item, &x, &y);
  count = (gsize) w * h;
  if (count > MAX_BINARY - 8) return fail (r, "FRAME_TOO_LARGE", "Filter mask exceeds 32 MiB", "layerId");
  header[0] = GUINT32_TO_BE (w); header[1] = GUINT32_TO_BE (h);
  data = g_malloc (count + 8);
  memcpy (data, header, 8);
  current = nc_filter_mask (item, &mw, &mh);
  if (current && (mw != w || mh != h))
    {
      g_autoptr (GeglBuffer) buffer = nc_filter_mask_buffer (current, mw, mh, w, h);
      scaled = g_malloc (count);
      gegl_buffer_get (buffer, NULL, 1.0, babl_format ("Y u8"), scaled, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      current = scaled;
    }
  if (current)
    memcpy (data + 8, current, count);
  else
    memset (data + 8, 255, count);

  if (str_eq (r->command, "filter.maskBytes"))
    {
      if (! current) return invalid (r, "layerId");
      r->pixels = g_memdup2 (data + 8, count);
      r->length = count;
      set_rect (r->data, x, y, w, h);
      return TRUE;
    }
  if (str_eq (r->command, "document.openFilterMask"))
    {
      GimpImage *editor = gimp_create_image (image->gimp, w, h, GIMP_RGB, GIMP_PRECISION_U8_NON_LINEAR, FALSE);
      GimpLayer *paint = gimp_layer_new (editor, w, h, gimp_image_get_layer_format (editor, FALSE),
                                         "Filter mask", 1.0, GIMP_LAYER_MODE_NORMAL);
      g_autofree gchar *title = g_strdup_printf ("%s — Filter Mask", gimp_object_get_name (layer));
      gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (paint)), NULL, 0,
                       babl_format ("Y' u8"), data + 8, GEGL_AUTO_ROWSTRIDE);
      gimp_image_add_layer (editor, paint, NULL, 0, FALSE);
      g_object_set_data (G_OBJECT (editor), "nc-filter-mask-tab", GINT_TO_POINTER (1));
      gimp_image_clean_all (editor);
      return register_document (r, editor, title, FALSE, FALSE);
    }

  if (str_eq (action, "contents"))
    {
      const gchar *doc_id = get_string (r->args, "sourceDocument");
      gint64 inc, rev;
      GimpPickable *pick;
      g_autoptr (GimpNextMaskViews) views = NULL;
      source = doc_id ? g_hash_table_lookup (r->worker->documents, doc_id) : NULL;
      if (! source || source == r->doc || source->interaction || source->protected_open ||
          g_object_get_data (G_OBJECT (source->image), "nc-filter-mask-tab") != GINT_TO_POINTER (1) ||
          ! get_int (r->args, "sourceIncarnation", &inc) || (guint64) inc != source->incarnation ||
          ! get_int (r->args, "sourceRevision", &rev) || (guint64) rev != source->revision)
        return fail (r, "STALE_REVISION", "The mask contents changed during save", "sourceDocument");
      if (gimp_image_get_width (source->image) != w || gimp_image_get_height (source->image) != h)
        return fail (r, "INVALID_TARGET", "The filter mask and layer must have the same dimensions", "layerId");
      views = gimp_next_hide_inspected_masks (source->image);
      pick = GIMP_PICKABLE (gimp_image_get_projection (source->image));
      gimp_pickable_flush (pick);
      gegl_buffer_get (gimp_pickable_get_buffer (pick), GEGL_RECTANGLE (0,0,w,h), 1.0,
                       babl_format ("Y' u8"), data + 8, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
    }
  else if (str_eq (action, "selection"))
    {
      GimpChannel *selection = gimp_image_get_mask (image);
      if (gimp_channel_is_empty (selection))
        return fail (r, "INVALID_TARGET", "Select the area where filters should appear", "selection");
      gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (selection)), GEGL_RECTANGLE (x,y,w,h),
                       1., babl_format ("Y u8"), data + 8, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
    }
  else if (str_eq (action, "import"))
    {
      const gchar *path = get_string (r->args, "path");
      g_autoptr (GMappedFile) map = path && g_path_is_absolute (path) ? g_mapped_file_new (path, FALSE, NULL) : NULL;
      if (! map || g_mapped_file_get_length (map) != count) return invalid (r, "path");
      memcpy (data + 8, g_mapped_file_get_contents (map), count);
    }
  else if (str_eq (action, "invert"))
    {
      for (gsize i = 0; i < count; i++) data[8+i] = 255 - data[8+i];
    }
  else if (! str_eq (action, "remove")) return invalid (r, "action");

  if (str_eq (action, "remove") ? ! current : current && ! memcmp (current, data + 8, count))
    {
      if (source)
        {
          gimp_image_clean_all (source->image);
          source->metadata_dirty = FALSE;
        }
      json_object_set_string_member (r->data, "version", version ? version : "none");
      return TRUE;
    }

  next = g_uuid_string_random ();
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Edit Smart Filter mask");
  if (str_eq (action, "remove"))
    gimp_item_parasite_detach (item, NC_FILTER_MASK, TRUE);
  else
    {
      p = gimp_parasite_new (NC_FILTER_MASK, GIMP_PARASITE_PERSISTENT | GIMP_PARASITE_UNDOABLE,
                             count + 8, data);
      gimp_item_parasite_attach (item, p, TRUE);
      gimp_parasite_free (p);
    }
  attach_uid (item, NC_FILTER_MASK_VERSION, next, TRUE);
  gimp_image_undo_group_end (image);
  if (source)
    {
      gimp_image_clean_all (source->image);
      source->metadata_dirty = FALSE;
    }
  json_object_set_string_member (r->data, "version", next);
  r->doc->revision++;
  return TRUE;
}
