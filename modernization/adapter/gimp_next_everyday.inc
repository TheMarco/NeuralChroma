/* SPDX-License-Identifier: GPL-3.0-or-later
 * Desktop editing operations. Validate every target before starting an undo group.
 */
static gboolean
layer_properties (Request *r)
{
  GimpImage *image = r->doc->image;
  const gchar *key = get_string (r->args, "property");
  gboolean alpha = str_eq (key, "alpha"), position = str_eq (key, "position");
  gboolean lock = FALSE, changed = FALSE;
  gint64 tag = 0;
  GimpLayer *primary = lookup_layer (r, "layerId");
  g_autoptr (GPtrArray) targets = NULL;
  guint i;

  if (!primary) return FALSE;
  if (alpha || position)
    {
      if (!get_bool (r->args, "locked", &lock)) return invalid (r, "locked");
    }
  else if (!str_eq (key, "tag") || !get_int (r->args, "tag", &tag) ||
           tag < GIMP_COLOR_TAG_NONE || tag > GIMP_COLOR_TAG_GRAY)
    return invalid (r, "tag");
  targets = resolve_target_layers (r, primary, FALSE);
  if (!targets) return FALSE;
  for (i = 0; i < targets->len; i++)
    {
      GimpLayer *l = g_ptr_array_index (targets, i);
      if ((alpha && (!gimp_layer_can_lock_alpha (l) || !gimp_drawable_has_alpha (GIMP_DRAWABLE (l)))) ||
          (position && !gimp_item_can_lock_position (GIMP_ITEM (l))))
        return fail (r, "INVALID_TARGET", "Choose layers supporting this lock. Enable transparency for alpha lock.", "layerId");
      if (alpha ? gimp_layer_get_lock_alpha (l) != lock :
          position ? gimp_item_get_lock_position (GIMP_ITEM (l)) != lock :
          gimp_item_get_color_tag (GIMP_ITEM (l)) != tag)
        changed = TRUE;
    }
  if (!changed) return TRUE;

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_ITEM_PROPERTIES, "Layer properties");
  for (i = 0; i < targets->len; i++)
    {
      GimpLayer *l = g_ptr_array_index (targets, i);
      if (alpha) gimp_layer_set_lock_alpha (l, lock, TRUE);
      else if (position) gimp_item_set_lock_position (GIMP_ITEM (l), lock, TRUE);
      else gimp_item_set_color_tag (GIMP_ITEM (l), tag, TRUE);
    }
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

static gboolean
move_layer_set (Request *r, GimpLayer *dragged, GimpLayer *parent, gint position)
{
  GimpImage *image = r->doc->image;
  g_autoptr (GPtrArray) roots = g_ptr_array_new ();
  GimpContainer *stack = parent ? gimp_viewable_get_children (GIMP_VIEWABLE (parent)) : gimp_image_get_layers (image);
  GimpItem *anchor = NULL;
  gint i, n = gimp_container_get_n_children (stack);
  gboolean changed = FALSE;

  if (!ordered_layer_roots (r, 256, roots)) return FALSE;
  if (!g_ptr_array_find (roots, dragged, NULL) && !layer_has_ancestor_in_array (dragged, roots))
    return invalid (r, "layerIds");
  for (i = 0; i < (gint) roots->len; i++)
    {
      GimpLayer *layer = g_ptr_array_index (roots, i);
      if (parent && (parent == layer || gimp_viewable_is_ancestor (GIMP_VIEWABLE (layer), GIMP_VIEWABLE (parent))))
        return invalid (r, "parentId");
    }
  /* The UI computes position excluding just the dragged row. Resolve it to a
   * stationary sibling before changing the stack, then insert back to front. */
  for (i = 0; i < n; i++)
    {
      GimpItem *row = GIMP_ITEM (gimp_container_get_child_by_index (stack, i));
      if (row == GIMP_ITEM (dragged)) continue;
      if (position-- <= 0 && !g_ptr_array_find (roots, row, NULL)) { anchor = row; break; }
    }
  for (i = (gint) roots->len - 1; i >= 0; i--)
    {
      GimpItem *row = g_ptr_array_index (roots, i);
      gint index = anchor ? gimp_item_get_index (anchor) : gimp_container_get_n_children (stack);
      gboolean same = gimp_item_get_container (row) == stack;
      if (same && gimp_item_get_index (row) < index) index--;
      if (!same || gimp_item_get_index (row) != index)
        {
          /* Even opening an empty group clears redo. Wait for the first move. */
          if (!changed)
            gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_ITEM_REORDER, "Reorder layers");
          if (!gimp_image_reorder_item (image, row, GIMP_ITEM (parent), index, TRUE, "Reorder layers"))
            {
              gimp_image_undo_group_end (image);
              if (changed) gimp_image_undo (image);
              return fail (r, "FAILED", "Cannot reorder layers", "layerIds");
            }
          changed = TRUE;
        }
      anchor = row;
    }
  if (changed)
    {
      gimp_image_undo_group_end (image);
      r->doc->revision++;
    }
  return TRUE;
}

/* GIMP prepends guides. Compare positions without relying on list order, and
 * consume each match once so coincident guides retain their multiplicity. */
static gboolean
same_guides (GimpImage *image,
             JsonArray *guides)
{
  GimpGuide *remaining[512];
  guint count = 0;
  GList *it;

  for (it = gimp_image_get_guides (image); it; it = it->next)
    if (!gimp_guide_is_custom (it->data))
      {
        if (count == G_N_ELEMENTS (remaining)) return FALSE;
        remaining[count++] = it->data;
      }
  if (count != json_array_get_length (guides)) return FALSE;
  while (count)
    {
      JsonObject *entry = json_array_get_object_element (guides, count - 1);
      GimpOrientationType axis = str_eq (get_string (entry, "axis"), "h")
                               ? GIMP_ORIENTATION_HORIZONTAL : GIMP_ORIENTATION_VERTICAL;
      gint pos = json_object_get_int_member (entry, "pos");
      guint i;

      for (i = 0; i < count; i++)
        if (gimp_guide_get_orientation (remaining[i]) == axis &&
            gimp_guide_get_position (remaining[i]) == pos)
          break;
      if (i == count) return FALSE;
      remaining[i] = remaining[--count];
    }
  return TRUE;
}

static gboolean
update_guides (Request *r)
{
  GimpImage *image = r->doc->image;
  JsonNode *node = json_object_get_member (r->args, "guides");
  JsonArray *guides;
  guint i;
  GList *it, *next;
  if (!node || !JSON_NODE_HOLDS_ARRAY (node)) return invalid (r, "guides");
  guides = json_node_get_array (node);
  if (json_array_get_length (guides) > 512) return invalid (r, "guides");
  for (i = 0; i < json_array_get_length (guides); i++)
    {
      JsonNode *entry = json_array_get_element (guides, i);
      JsonObject *g;
      const gchar *axis;
      gint64 pos;
      if (!JSON_NODE_HOLDS_OBJECT (entry)) return invalid (r, "guides");
      g = json_node_get_object (entry);
      axis = get_string (g, "axis");
      if ((!str_eq (axis, "h") && !str_eq (axis, "v")) || !get_int (g, "pos", &pos) ||
          pos < 0 || pos > (str_eq (axis, "h") ? gimp_image_get_height (image) : gimp_image_get_width (image)))
        return invalid (r, "guides");
    }
  if (same_guides (image, guides)) return TRUE;

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_GUIDE, "Set guides");
  for (it = gimp_image_get_guides (image); it; it = next)
    {
      next = it->next;
      if (!gimp_guide_is_custom (it->data)) gimp_image_remove_guide (image, it->data, TRUE);
    }
  for (i = 0; i < json_array_get_length (guides); i++)
    {
      JsonObject *g = json_array_get_object_element (guides, i);
      gint pos = json_object_get_int_member (g, "pos");
      if (str_eq (get_string (g, "axis"), "h")) gimp_image_add_hguide (image, pos, TRUE);
      else gimp_image_add_vguide (image, pos, TRUE);
    }
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

static gboolean
straighten_image (Request *r)
{
  GimpImage *image = r->doc->image;
  GimpMatrix3 matrix;
  gdouble angle, cx = gimp_image_get_width (image) / 2.0, cy = gimp_image_get_height (image) / 2.0;
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  GList *it;
  gboolean slices;

  if (!get_number (r->args, "angle", &angle) || !isfinite (angle) || fabs (angle) > 45 || fabs (angle) < 0.001)
    return invalid (r, "angle");
  for (it = layers; it; it = it->next)
    {
      GimpItem *item = it->data;
      if (gimp_item_is_position_locked (item, NULL) || gimp_item_is_content_locked (item, NULL) ||
          gimp_item_is_text_layer (item) || GIMP_IS_LINK_LAYER (item) ||
          gimp_item_parasite_find (item, NC_BOARD) || gimp_item_parasite_find (item, SMART_META) ||
          gimp_item_parasite_find (item, SHAPE_PARASITE_NAME))
        return fail (r, "INVALID_TARGET", "Straighten supports unlocked raster artwork. Use a flattened copy for this project.", "angle");
    }
  gimp_matrix3_identity (&matrix);
  gimp_matrix3_translate (&matrix, -cx, -cy);
  gimp_matrix3_rotate (&matrix, angle * G_PI / 180.0);
  gimp_matrix3_translate (&matrix, cx, cy);
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_TRANSFORM, "Straighten");
  slices = begin_slice_edit (image, GIMP_UNDO_GROUP_IMAGE_TRANSFORM,
                            matrix.coeff[0][0], matrix.coeff[0][1], matrix.coeff[1][0], matrix.coeff[1][1],
                            matrix.coeff[0][2], matrix.coeff[1][2]);
  for (it = layers; it; it = it->next)
    if (!GIMP_IS_GROUP_LAYER (it->data) && !gimp_drawable_has_alpha (it->data))
      gimp_layer_add_alpha (it->data);
  gimp_image_transform (image, gimp_get_user_context (image->gimp), &matrix, GIMP_TRANSFORM_FORWARD,
                        GIMP_INTERPOLATION_CUBIC, GIMP_TRANSFORM_RESIZE_CLIP, NULL);
  if (slices) gimp_image_undo_group_end (image);
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

static gboolean
replace_text_set (Request *r)
{
  GimpImage *image = r->doc->image;
  JsonNode *node = json_object_get_member (r->args, "edits");
  JsonObject *original = r->args;
  JsonArray *edits;
  guint i;
  guint64 rev = r->doc->revision;
  gboolean changed = FALSE;
  if (!node || !JSON_NODE_HOLDS_ARRAY (node)) return invalid (r, "edits");
  edits = json_node_get_array (node);
  if (!json_array_get_length (edits) || json_array_get_length (edits) > 256) return invalid (r, "edits");
  for (i = 0; i < json_array_get_length (edits); i++)
    {
      JsonNode *entry = json_array_get_element (edits, i);
      JsonObject *edit;
      GimpLayer *layer;
      gboolean would_change;
      if (!JSON_NODE_HOLDS_OBJECT (entry)) return invalid (r, "edits");
      edit = json_node_get_object (entry);
      layer = find_layer (image, get_string (edit, "layerId"));
      if (!layer || !gimp_item_is_text_layer (GIMP_ITEM (layer)) || gimp_item_is_content_locked (GIMP_ITEM (layer), NULL) ||
          !get_string (edit, "content"))
        return invalid (r, "edits");
      if (!check_text_change (r, layer, edit, &would_change)) return FALSE;
      changed |= would_change;
    }
  if (!changed) return TRUE;

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_TEXT, "Replace text");
  for (i = 0; i < json_array_get_length (edits); i++)
    {
      gboolean ok;
      r->args = json_array_get_object_element (edits, i);
      ok = change_text (r, find_layer (image, get_string (r->args, "layerId")));
      r->args = original;
      if (!ok)
        {
          gimp_image_undo_group_end (image);
          if (i) gimp_image_undo (image);
          r->doc->revision = rev;
          return FALSE;
        }
    }
  gimp_image_undo_group_end (image);
  r->doc->revision = rev + 1;
  return TRUE;
}

static gboolean
transfer_mask (Request *r)
{
  GimpImage *image = r->doc->image;
  GimpLayer *dst = lookup_layer (r, "layerId"), *src;
  GimpLayerMask *from, *to;
  gboolean move = FALSE, replace = FALSE, had_mask;
  gint sx, sy, dx, dy;
  GError *error = NULL;

  if (!dst || !(src = lookup_layer (r, "sourceLayerId"))) return FALSE;
  if (src == dst || !get_bool (r->args, "move", &move) || !get_bool (r->args, "replace", &replace))
    return invalid (r, "sourceLayerId");
  from = gimp_layer_get_mask (src);
  to = gimp_layer_get_mask (dst);
  had_mask = to != NULL;
  if (!from || parasite_string (GIMP_ITEM (from), NC_VECTOR) || (to && !replace) || gimp_next_mask_locked (dst) ||
      (to && (gimp_item_is_content_locked (GIMP_ITEM (to), NULL) || parasite_string (GIMP_ITEM (to), NC_VECTOR))) ||
      (move && (gimp_next_mask_locked (src) || gimp_item_is_content_locked (GIMP_ITEM (from), NULL))))
    return fail (r, "INVALID_TARGET", "Choose an editable pixel mask and destination", "layerId");
  gimp_item_get_offset (GIMP_ITEM (src), &sx, &sy);
  gimp_item_get_offset (GIMP_ITEM (dst), &dx, &dy);
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_MASK, move ? "Move mask" : "Copy mask");
  if (to) gimp_layer_apply_mask (dst, GIMP_MASK_DISCARD, TRUE);
  to = gimp_layer_create_mask (dst, GIMP_ADD_MASK_BLACK, NULL);
  if (to)
    gegl_buffer_copy (gimp_drawable_get_buffer (GIMP_DRAWABLE (from)),
                      GEGL_RECTANGLE (dx-sx, dy-sy, gimp_item_get_width (GIMP_ITEM (dst)), gimp_item_get_height (GIMP_ITEM (dst))),
                      GEGL_ABYSS_NONE, gimp_drawable_get_buffer (GIMP_DRAWABLE (to)), NULL);
  if (!to || !gimp_layer_add_mask (dst, to, FALSE, TRUE, &error))
    {
      g_clear_object (&to);
      gimp_image_undo_group_end (image);
      if (had_mask) gimp_image_undo (image);
      g_clear_error (&error);
      return fail (r, "FAILED", "Could not transfer mask", "layerId");
    }
  if (move) gimp_layer_apply_mask (src, GIMP_MASK_DISCARD, TRUE);
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

/* A snapshot is requested for unrelated edits too. Digest only adjusted masks,
 * once per buffer change, in native row order with bounded scratch space. */
typedef struct
{
  gint  stale;
  gchar hex[65];
} MaskDigest;

static void
mask_buffer_changed (GeglBuffer          *buffer,
                     const GeglRectangle *area,
                     MaskDigest          *digest)
{
  g_atomic_int_set (&digest->stale, TRUE);
}

static const gchar *
mask_render_digest (GeglBuffer *buffer)
{
  MaskDigest *digest = g_object_get_data (G_OBJECT (buffer), "nc-mask-digest");

  if (!digest)
    {
      digest = g_new0 (MaskDigest, 1);
      digest->stale = TRUE;
      g_object_set_data_full (G_OBJECT (buffer), "nc-mask-digest", digest, g_free);
      gegl_buffer_signal_connect (buffer, "changed", G_CALLBACK (mask_buffer_changed), digest);
    }
  if (g_atomic_int_get (&digest->stale))
    {
      const Babl *format = gegl_buffer_get_format (buffer);
      GeglRectangle rect = *gegl_buffer_get_extent (buffer);
      gsize stride = (gsize) rect.width * babl_format_get_bytes_per_pixel (format);
      gint rows = MIN (rect.height, MAX (1, (256 * 1024) / stride));
      gint left = rect.height;
      g_autofree guint8 *pixels = g_malloc (stride * rows);
      g_autoptr (GChecksum) sum = g_checksum_new (G_CHECKSUM_SHA256);

      g_atomic_int_set (&digest->stale, FALSE);
      while (left > 0)
        {
          rect.height = MIN (rows, left);
          gegl_buffer_get (buffer, &rect, 1, format, pixels, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
          g_checksum_update (sum, pixels, stride * rect.height);
          rect.y += rect.height;
          left -= rect.height;
        }
      g_strlcpy (digest->hex, g_checksum_get_string (sum), sizeof (digest->hex));
    }
  return digest->hex;
}

static JsonObject *
current_mask_settings (GimpLayerMask *mask)
{
  GimpItem *item = GIMP_ITEM (mask);
  g_autoptr (JsonObject) info = snapshot_parasite_json (item, "nc-mask-control-v1");
  const GimpParasite *original;
  const gchar *render;
  GeglBuffer *buffer;
  guint32 saved_size = 0;
  gsize bytes;

  if (!info || !(render = get_string (info, "render"))) return NULL;
  original = gimp_item_parasite_find (item, "nc-mask-original-v1");
  if (!original || !gimp_parasite_get_data (original, &saved_size)) return NULL;
  buffer = gimp_drawable_get_buffer (GIMP_DRAWABLE (mask));
  bytes = (gsize) gegl_buffer_get_width (buffer) * gegl_buffer_get_height (buffer) *
          babl_format_get_bytes_per_pixel (gegl_buffer_get_format (buffer));
  if (!bytes || bytes > 64 * 1024 * 1024 || bytes != saved_size ||
      !str_eq (render, mask_render_digest (buffer)))
    return NULL;
  return g_steal_pointer (&info);
}

/* Keep the unmodified channel in XCF. If painting changed the rendered result
 * in the meantime, use the newly painted mask as the next base. */
static gboolean
mask_properties (Request *r)
{
  GimpImage *image = r->doc->image;
  GimpLayer *layer = lookup_layer (r, "layerId");
  GimpLayerMask *mask = layer ? gimp_layer_get_mask (layer) : NULL;
  GimpItem *item = GIMP_ITEM (mask);
  GimpDrawable *drawable = GIMP_DRAWABLE (mask);
  GeglBuffer *buffer, *temp;
  const Babl *format;
  gint w, h, bpp, y;
  gsize bytes;
  gdouble density, feather, old_density = 100, old_feather = 0;
  const GimpParasite *original;
  const void *saved;
  g_autofree gfloat *row = NULL;
  g_autoptr (JsonObject) meta = NULL;

  if (!layer) return FALSE;
  if (!mask || gimp_item_is_content_locked (item, NULL) || gimp_next_mask_locked (layer) || parasite_string (item, NC_VECTOR))
    return fail (r, "INVALID_TARGET", "Select an editable pixel mask", "layerId");
  if (!get_number (r->args, "density", &density) || density < 0 || density > 100 ||
      !get_number (r->args, "feather", &feather) || feather < 0 || feather > 250)
    return invalid (r, "density");
  meta = current_mask_settings (mask);
  if (meta)
    {
      get_number (meta, "density", &old_density);
      get_number (meta, "feather", &old_feather);
    }
  if (density == old_density && feather == old_feather) return TRUE;

  buffer = gimp_drawable_get_buffer (drawable);
  format = gegl_buffer_get_format (buffer);
  w = gegl_buffer_get_width (buffer);
  h = gegl_buffer_get_height (buffer);
  bpp = babl_format_get_bytes_per_pixel (format);
  bytes = (gsize) w*h*bpp;
  if (bytes > 64*1024*1024)
    return fail (r, "INVALID_TARGET", "Editable mask source exceeds 64 MiB", "layerId");
  original = meta ? gimp_item_parasite_find (item, "nc-mask-original-v1") : NULL;
  saved = original ? gimp_parasite_get_data (original, NULL) : NULL;
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_MASK, "Mask properties");
  gimp_drawable_push_undo (drawable, "Mask properties", NULL, 0, 0, w, h);
  if (saved)
    gegl_buffer_set (buffer, NULL, 0, format, saved, GEGL_AUTO_ROWSTRIDE);
  else
    {
      g_autofree guint8 *pixels = g_malloc (bytes);
      GimpParasite *p;
      gegl_buffer_get (buffer, NULL, 1, format, pixels, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      p = gimp_parasite_new ("nc-mask-original-v1", GIMP_PARASITE_PERSISTENT | GIMP_PARASITE_UNDOABLE, bytes, pixels);
      gimp_item_parasite_attach (item, p, TRUE);
      gimp_parasite_free (p);
    }
  if (feather > 0)
    {
      temp = gegl_buffer_dup (buffer);
      gimp_gegl_apply_gaussian_blur (temp, NULL, NULL, buffer, NULL, feather, feather, GAUSSIAN_BLUR_ABYSS_CLAMP);
      g_object_unref (temp);
    }
  if (density < 100)
    {
      row = g_new (gfloat, w);
      for (y = 0; y < h; y++)
        {
          GeglRectangle line = {0,y,w,1};
          gegl_buffer_get (buffer, &line, 1, babl_format ("Y float"), row, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
          for (gint x = 0; x < w; x++) row[x] = 1.0 - (1.0 - row[x]) * density / 100.0;
          gegl_buffer_set (buffer, &line, 0, babl_format ("Y float"), row, GEGL_AUTO_ROWSTRIDE);
        }
    }
  if (density == 100 && feather == 0)
    {
      gimp_item_parasite_detach (item, "nc-mask-original-v1", TRUE);
      gimp_item_parasite_detach (item, "nc-mask-control-v1", TRUE);
    }
  else
    {
      g_autoptr (JsonObject) info = json_object_new ();
      json_object_set_double_member (info, "density", density);
      json_object_set_double_member (info, "feather", feather);
      json_object_set_string_member (info, "render", mask_render_digest (buffer));
      attach_parasite_json (item, "nc-mask-control-v1", info, TRUE);
    }
  gimp_drawable_update (drawable, 0, 0, w, h);
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

/* A narrow passage disappears after eroding the matching region. Flood from
 * the seed again, then expand just that connected island back to its edge. */
static gboolean
fill_line_art (Request *r, GimpDrawable *target, GimpFillOptions *options,
               GimpPickable *source, gint sx, gint sy, gint ox, gint oy,
               gboolean transparent, gdouble tolerance, gint gap, gint grow)
{
  GeglBuffer *region, *paint;
  gint w = gimp_item_get_width (GIMP_ITEM (target));
  gint h = gimp_item_get_height (GIMP_ITEM (target));
  GimpLayerMode mode = gimp_context_get_paint_mode (GIMP_CONTEXT (options));
  GeglRectangle local = {0, 0, w, h};
  gint radius = (gap + 1) / 2;
  gimp_pickable_flush (source);
  region = gimp_pickable_contiguous_region_by_seed (source, TRUE, tolerance, transparent,
                     GIMP_SELECT_CRITERION_COMPOSITE, FALSE, sx, sy);
  if (!region) return invalid (r, "coords");
  if (radius)
    {
      GimpChannel *channel;
      gfloat level = 0;
      gimp_gegl_apply_shrink (region, NULL, NULL, region, gegl_buffer_get_extent (region), radius, radius, TRUE);
      gegl_buffer_sample (region, sx, sy, NULL, &level, babl_format ("Y float"), GEGL_SAMPLER_NEAREST, GEGL_ABYSS_NONE);
      if (level < 0.5)
        {
          g_object_unref (region);
          return fail (r, "INVALID_TARGET", "Click farther inside the region or reduce Close Gap.", "gap");
        }
      channel = gimp_channel_new_from_buffer (r->doc->image, region, "Fill region", NULL);
      g_object_unref (region);
      region = gimp_pickable_contiguous_region_by_seed (GIMP_PICKABLE (channel), FALSE, 0.49, TRUE,
                          GIMP_SELECT_CRITERION_COMPOSITE, FALSE, sx, sy);
      g_object_unref (channel);
      if (!region) return invalid (r, "coords");
    }
  gimp_gegl_apply_grow (region, NULL, NULL, region, gegl_buffer_get_extent (region),
                        radius + grow, radius + grow);
  paint = gimp_fill_options_create_buffer (options, target, &local, 0, 0);
  gimp_gegl_apply_opacity (paint, NULL, NULL, paint, region, -ox, -oy, 1.0);
  gimp_drawable_apply_buffer (target, paint, &local, TRUE, "Fill line art",
      gimp_context_get_opacity (GIMP_CONTEXT (options)), mode, GIMP_LAYER_COLOR_SPACE_AUTO,
      GIMP_LAYER_COLOR_SPACE_AUTO, gimp_layer_mode_get_paint_composite_mode (mode), NULL, 0, 0);
  gimp_drawable_update (target, 0, 0, w, h);
  g_object_unref (paint);
  g_object_unref (region);
  r->doc->revision++;
  return TRUE;
}
