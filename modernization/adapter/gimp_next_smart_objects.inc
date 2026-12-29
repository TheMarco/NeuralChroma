/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Layers reference one immutable document resource per source payload. */
#include "xcf/xcf.h"
#include "gegl/gimp-gegl-apply-operation.h"

/* Native XCF never crosses the 32 MiB IPC frame. Keep this below the
 * 256 MiB per-parasite limit in app/xcf/xcf-load.c, including on reload. */

static gpointer
smart_resize_cache (gpointer data, gsize size)
{
  return size > SMART_XCF_LIMIT ? NULL : g_try_realloc (data, size);
}

static GBytes *
smart_encode (Request   *r,
              GimpImage *image)
{
  g_autoptr (GOutputStream) out = g_memory_output_stream_new (NULL, 0, smart_resize_cache, g_free);
  g_autoptr (GError) error = NULL;

  if (! xcf_save_stream (image->gimp, image, out, NULL, NULL, &error))
    {
      if (g_memory_output_stream_get_size (G_MEMORY_OUTPUT_STREAM (out)) >= SMART_XCF_LIMIT)
        fail (r, "FRAME_TOO_LARGE", "Smart Object cache exceeds 128 MiB as XCF. Reduce source dimensions or flatten a copy.", "sourceDocument");
      else
        fail (r, "FAILED", error ? error->message : "Could not embed layer contents", "sourceDocument");
      return NULL;
    }
  if (g_memory_output_stream_get_data_size (G_MEMORY_OUTPUT_STREAM (out)) > SMART_XCF_LIMIT)
    {
      fail (r, "FRAME_TOO_LARGE", "Smart Object cache exceeds 128 MiB as XCF. Reduce source dimensions or flatten a copy.", "sourceDocument");
      return NULL;
    }
  return g_memory_output_stream_steal_as_bytes (G_MEMORY_OUTPUT_STREAM (out));
}

static GimpImage *
smart_decode (Request *r, GimpItem *item)
{
  const GimpParasite *p = nc_cache_find (item);
  guint32 size = 0;
  const gchar *bytes = p ? gimp_parasite_get_data (p, &size) : NULL;
  g_autoptr (GInputStream) in = NULL;
  g_autoptr (GError) error = NULL;
  GimpImage *image;

  if (! bytes || size < 14 || size > SMART_XCF_LIMIT || memcmp (bytes, "gimp xcf ", 9))
    {
      fail (r, "INVALID_TARGET", "Missing or unsupported embedded document", "layerId");
      return NULL;
    }
  in = g_memory_input_stream_new_from_data (bytes, size, NULL);
  image = xcf_load_stream (r->doc->image->gimp, in, NULL, NULL, &error);
  if (! image)
    {
      fail (r, "FAILED", error ? error->message : "Could not read embedded document", "layerId");
      return NULL;
    }
  gimp_image_set_file (image, NULL);
  gimp_image_set_imported_file (image, NULL);
  gimp_image_clean_all (image);
  return image;
}

#include "gimp_next_placement.inc"

static void
smart_store (GimpItem *item, const gchar *hash, const gchar *id, const gchar *version,
             const gchar *format, gint width, gint height)
{
  gboolean undo = gimp_item_is_attached (item);
  g_autoptr (JsonObject) previous=snapshot_parasite_json (item,SMART_META);
  g_autoptr (JsonObject) meta = json_object_new ();
  if (previous && json_object_has_member (previous,"quad"))
    json_object_set_member (meta,"quad",json_node_copy (json_object_get_member (previous,"quad")));
  json_object_set_string_member (meta, "id", id);
  json_object_set_string_member (meta, "version", version);
  json_object_set_string_member (meta, "format", format);
  json_object_set_int_member (meta, "sourceWidth", width);
  json_object_set_int_member (meta, "sourceHeight", height);
  json_object_set_string_member (meta, "sourceHash", hash);
  attach_parasite_json (item, SMART_META, meta, undo);
  gimp_item_set_lock_content (item, TRUE, undo);
}

static GimpLayer *
smart_render (GimpImage *source, GimpImage *parent, const gchar *name)
{
  GimpPickable *pick = GIMP_PICKABLE (gimp_image_get_projection (source));
  gint width = gimp_image_get_width (source);
  gint height = gimp_image_get_height (source);
  GeglRectangle rect = { 0, 0, width, height };
  g_autoptr (GeglBuffer) crop = NULL;
  g_autoptr (GimpNextMaskViews) views = gimp_next_hide_inspected_masks (source);

  sync_clipping_masks (source);
  gimp_pickable_flush (pick);
  crop = gegl_buffer_create_sub_buffer (gimp_pickable_get_buffer (pick), &rect);
  return gimp_layer_new_from_gegl_buffer (crop, parent, gimp_image_get_layer_format (parent, TRUE),
                                           name, 1.0, GIMP_LAYER_MODE_NORMAL,
                                           gimp_image_get_color_profile (source));
}

static gboolean
smart_convert (Request *r)
{
  GimpImage *image = r->doc->image;
  g_autoptr (GPtrArray) targets = resolve_target_layers (r, NULL, TRUE);
  g_autoptr (GimpImage) source = NULL;
  g_autoptr (GBytes) bytes = NULL;
  g_autofree gchar *hash = NULL;
  g_autofree gchar *id = g_uuid_string_random ();
  g_autofree gchar *version = g_uuid_string_random ();
  GimpLayer *first, *parent, *layer;
  gint index = G_MAXINT, x = G_MAXINT, y = G_MAXINT, x2 = G_MININT, y2 = G_MININT;
  gdouble xres, yres;
  g_autofree gchar *name = NULL;

  if (! targets) return FALSE;
  first = g_ptr_array_index (targets, 0);
  parent = gimp_layer_get_parent (first);
  name = g_strdup (optional_string (r->args, "name", gimp_object_get_name (first)));
  if (! valid_name (name)) return invalid (r, "name");
  if (gimp_image_get_base_type (image) == GIMP_INDEXED)
    return fail (r, "INVALID_TARGET", "Convert the document to RGB before embedding layers", "layerIds");

  /* Keep rendered layer-style companions together with their owners. */
  for (guint i = 0; i < targets->len; i++)
    {
      GimpItem *item = g_ptr_array_index (targets, i);
      const gchar *uid = parasite_string (item, LAYER_UID_PARASITE_NAME);
      GimpLayer *fx = uid ? find_fx_companion (gimp_image_get_layers (image), uid, TRUE) : NULL;
      gint ox, oy;

      if (fx && ! g_ptr_array_find (targets, fx, NULL)) g_ptr_array_add (targets, fx);
      if (gimp_layer_get_parent (GIMP_LAYER (item)) != parent)
        return fail (r, "INVALID_TARGET", "Choose layers in the same group", "layerIds");
      if (gimp_item_is_position_locked (item, NULL))
        return fail (r, "TARGET_LOCKED", "Unlock layer position before converting", "layerIds");
      index = MIN (index, gimp_item_get_index (item));
      gimp_item_get_offset (item, &ox, &oy);
      x = MIN (x, ox); y = MIN (y, oy);
      x2 = MAX (x2, ox + gimp_item_get_width (item));
      y2 = MAX (y2, oy + gimp_item_get_height (item));
    }
  if (x2 <= x || y2 <= y || x2 - x > GIMP_MAX_IMAGE_SIZE || y2 - y > GIMP_MAX_IMAGE_SIZE ||
      (gint64) (x2 - x) * (y2 - y) > 100000000)
    return invalid (r, "layerIds");

  source = gimp_create_image (image->gimp, x2 - x, y2 - y, gimp_image_get_base_type (image),
                              gimp_image_get_precision (image), FALSE);
  gimp_image_undo_disable (source);
  gimp_image_get_resolution (image, &xres, &yres);
  gimp_image_set_resolution (source, xres, yres);
  gimp_image_set_color_profile (source, gimp_image_get_color_profile (image), NULL);
  for (guint i = 0; i < targets->len; i++)
    {
      GimpContainer *siblings = parent ? gimp_viewable_get_children (GIMP_VIEWABLE (parent)) : gimp_image_get_layers (image);
      GimpItem *item = GIMP_ITEM (gimp_container_get_child_by_index (siblings, index + i));
      GimpItem *copy;
      if (! item || ! g_ptr_array_find (targets, item, NULL))
        return fail (r, "INVALID_TARGET", "Select adjacent layers to preserve stacking order", "layerIds");
      copy = gimp_item_convert (item, source, GIMP_IS_LINK_LAYER (item) ? GIMP_TYPE_LAYER : G_TYPE_FROM_INSTANCE (item));
      if (! copy) return fail (r, "FAILED", "Could not copy the selected layers", "layerIds");
      gimp_object_set_name (GIMP_OBJECT (copy), gimp_object_get_name (item));
      if (targets->len == 1)
        {
          gimp_item_set_visible (copy, TRUE, FALSE);
          gimp_layer_set_opacity (GIMP_LAYER (copy), 1.0, FALSE);
          gimp_layer_set_mode (GIMP_LAYER (copy), GIMP_LAYER_MODE_NORMAL, FALSE);
          gimp_layer_set_composite_mode (GIMP_LAYER (copy), GIMP_LAYER_COMPOSITE_AUTO, FALSE);
        }
      if (! gimp_image_add_layer (source, GIMP_LAYER (copy), NULL, i, FALSE))
        return fail (r, "FAILED", "Could not build the embedded document", "layerIds");
      if (x || y) gimp_item_translate (copy, -x, -y, FALSE);
    }
  nc_cache_copy_referenced (image, source, FALSE);
  gimp_image_undo_enable (source);
  sync_clipping_masks (source);
  bytes = smart_encode (r, source);
  if (! bytes) return FALSE;
  layer = smart_render (source, image, name);
  if (! layer) return fail (r, "FAILED", "Could not render the embedded document", "layerIds");
  gimp_item_set_offset (GIMP_ITEM (layer), x, y);
  if (targets->len == 1)
    {
      GimpLayerMode mode = gimp_layer_get_mode (first);
      gimp_item_set_visible (GIMP_ITEM (layer), gimp_item_get_visible (GIMP_ITEM (first)), FALSE);
      gimp_layer_set_opacity (layer, gimp_layer_get_opacity (first), FALSE);
      gimp_layer_set_mode (layer, mode == GIMP_LAYER_MODE_PASS_THROUGH ? GIMP_LAYER_MODE_NORMAL : mode, FALSE);
      gimp_layer_set_composite_mode (layer, gimp_layer_get_composite_mode (first), FALSE);
    }
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Convert to Smart Object");
  if (! gimp_image_add_layer (image, layer, parent, index, TRUE))
    {
      gimp_image_undo_group_end (image);
      g_object_unref (layer);
      return fail (r, "FAILED", "Could not insert Smart Object", "layerIds");
    }
  hash = nc_cache_store (image, bytes, TRUE);
  smart_store (GIMP_ITEM (layer), hash, id, version, "xcf", x2 - x, y2 - y);
  for (guint i = 0; i < targets->len; i++)
    gimp_image_remove_layer (image, g_ptr_array_index (targets, i), TRUE, NULL);
  gimp_item_rename (GIMP_ITEM (layer), name, NULL);
  nc_cache_prune (image);
  gimp_image_undo_group_end (image);
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}

static void
smart_refresh (GimpLayer *target, GimpLayer *render)
{
  GimpItem *item = GIMP_ITEM (target);
  GeglBuffer *input = gimp_drawable_get_buffer (GIMP_DRAWABLE (render));
  GeglRectangle rect = { 0, 0, gimp_item_get_width (item), gimp_item_get_height (item) };
  g_autoptr (GeglBuffer) output = gegl_buffer_new (&rect, gimp_drawable_get_format (GIMP_DRAWABLE (target)));

  g_autoptr (JsonObject) meta=snapshot_parasite_json (item,SMART_META);
  gdouble q[8];
  if (smart_quad (meta,q))
    {
      GimpMatrix3 matrix;
      g_autoptr (GeglBuffer) scaled = NULL;
      gboolean exact_turn = TRUE;

      /* The eight rectangular orientations are pixel permutations. Scaling
       * in source orientation first also keeps a resized preview identical
       * when the user saves its unchanged contents after a turn. */
      for (gint i = 0; i < 8; i++)
        if (q[i] != 0 && q[i] != 1) exact_turn = FALSE;
      if (exact_turn)
        {
          gboolean swapped = q[0] == q[2];
          GeglRectangle size = { 0, 0, swapped ? rect.height : rect.width,
                                       swapped ? rect.width : rect.height };
          if (size.width != gegl_buffer_get_width (input) || size.height != gegl_buffer_get_height (input))
            {
              scaled = gegl_buffer_new (&size, gegl_buffer_get_format (output));
              gimp_gegl_apply_scale (input, NULL, NULL, scaled, GIMP_INTERPOLATION_CUBIC,
                                     (gdouble) size.width / gegl_buffer_get_width (input),
                                     (gdouble) size.height / gegl_buffer_get_height (input));
              input = scaled;
            }
        }
      gimp_matrix3_identity (&matrix);
      for (gint i=0;i<8;i++) q[i]*=(i%2?rect.height:rect.width);
      gimp_transform_matrix_perspective (&matrix,0,0,gegl_buffer_get_width (input),gegl_buffer_get_height (input),
                                          q[0],q[1],q[2],q[3],q[6],q[7],q[4],q[5]);
      gimp_gegl_apply_transform (input, NULL, NULL, output,
                                 exact_turn ? GIMP_INTERPOLATION_NONE : GIMP_INTERPOLATION_CUBIC, &matrix);
    }
  else if (rect.width == gegl_buffer_get_width (input) && rect.height == gegl_buffer_get_height (input))
    gegl_buffer_copy (input, NULL, GEGL_ABYSS_NONE, output, NULL);
  else
    gimp_gegl_apply_scale (input, NULL, NULL, output, GIMP_INTERPOLATION_CUBIC,
                           (gdouble) rect.width / gegl_buffer_get_width (input),
                           (gdouble) rect.height / gegl_buffer_get_height (input));
  gimp_item_get_offset (item, &rect.x, &rect.y);
  gimp_drawable_set_buffer_full (GIMP_DRAWABLE (target), TRUE, "Update Smart Object", output, &rect, TRUE);
}

static gboolean
smart_apply (Request *r)
{
  const gchar *doc_id = get_string (r->args, "sourceDocument");
  const gchar *id = get_string (r->args, "objectId");
  const gchar *version = get_string (r->args, "version");
  Document *source = doc_id ? g_hash_table_lookup (r->worker->documents, doc_id) : NULL;
  GimpImage *image = r->doc->image;
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  g_autoptr (GPtrArray) targets = g_ptr_array_new ();
  g_autoptr (GBytes) bytes = NULL;
  g_autofree gchar *hash = NULL;
  g_autofree gchar *next = g_uuid_string_random ();
  GimpLayer *render;
  gint64 inc, rev;
  gboolean replace = FALSE;
  gboolean linking = str_eq (r->command,"smart.link");
  gboolean embed = FALSE;
  const gchar *path = get_string (r->args,"path");
  g_autoptr (GimpImage) input = NULL;
  Document linked = {0};

  if (json_object_has_member (r->args, "replace") && ! get_bool (r->args, "replace", &replace))
    return invalid (r, "replace");
  if (linking)
    {
      if (json_object_has_member (r->args,"embed") && ! get_bool (r->args,"embed",&embed))
        return invalid (r,"embed");
      if (embed && path) return invalid (r,"path");
      if (! embed && (! path || ! g_path_is_absolute (path) || internal_staging_path (path) ||
          ! g_file_test (path,G_FILE_TEST_IS_REGULAR) || ! g_strcmp0 (path,r->doc->path)))
        return invalid (r,"path");
      source=&linked;
      replace=TRUE;
    }
  if (! id || ! version || ! source || source == r->doc ||
      (! linking && (! get_int (r->args, "sourceIncarnation", &inc) || (guint64) inc != source->incarnation)))
    return fail (r, "INVALID_TARGET", "The embedded document is no longer open", "sourceDocument");
  if (! linking && (! get_int (r->args, "sourceRevision", &rev) || (guint64) rev != source->revision))
    return fail (r, "STALE_REVISION", "Contents changed during save", "sourceRevision");
  if (source->interaction || source->protected_open ||
      (source->mode_preview_baselines && g_hash_table_size (source->mode_preview_baselines)))
    return fail (r, "BUSY_INTERACTION", "Resolve previews or protected content before updating", "sourceDocument");
  for (GList *l = layers; l; l = l->next)
    {
      g_autoptr (JsonObject) meta = snapshot_parasite_json (l->data, SMART_META);
      if (! meta || ! str_eq (id, get_string (meta, "id"))) continue;
      if (! str_eq (version, get_string (meta, "version")))
        return fail (r, "STALE_REVISION", "Smart Object source has changed. Reopen its contents.", "version");
      if (embed && (! get_string (meta,"linkedFile") || ! nc_cache_find (l->data)))
        return fail (r,"INVALID_TARGET","No cached link to embed","objectId");
      g_ptr_array_add (targets, l->data);
    }
  if (! targets->len)
    return fail (r, "INVALID_TARGET", "The parent no longer contains this Smart Object", "objectId");
  if (embed)
    {
      gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Embed Linked Contents");
      for (guint i=0;i<targets->len;i++)
        {
          GimpItem *item=g_ptr_array_index (targets,i);
          g_autoptr (JsonObject) meta=snapshot_parasite_json (item,SMART_META);
          json_object_remove_member (meta,"linkedFile");
          json_object_set_string_member (meta,"version",next);
          attach_parasite_json (item,SMART_META,meta,TRUE);
        }
      gimp_image_undo_group_end (image);
      json_object_set_string_member (r->data,"version",next);
      json_object_set_int_member (r->data,"instances",targets->len);
      r->doc->revision++;
      return TRUE;
    }
  if (linking)
    {
      GError *error=NULL;
      input=gimp_next_open_batch_input (r->worker->session,path,&error);
      if (! input) return native_error (r,error,"path");
      linked.image=input;
    }
  if (! replace && source->path && *source->path)
    return fail (r, "INVALID_TARGET", "Use Replace Contents for an existing project", "sourceDocument");
  bytes = smart_encode (r, source->image);
  if (! bytes) return FALSE;
  render = smart_render (source->image, image, "Embedded contents");
  if (! render) return fail (r, "FAILED", "Could not render embedded contents", "sourceDocument");
  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Update Smart Object instances");
  hash = nc_cache_store (image, bytes, TRUE);
  for (guint i = 0; i < targets->len; i++)
    {
      GimpLayer *layer = g_ptr_array_index (targets, i);
      smart_refresh (layer, render);
      smart_store (GIMP_ITEM (layer), hash, id, next, "xcf",
                   gimp_image_get_width (source->image), gimp_image_get_height (source->image));
      if (linking)
        {
          g_autoptr (JsonObject) meta=snapshot_parasite_json (GIMP_ITEM (layer),SMART_META);
          json_object_set_string_member (meta,"linkedFile",path);
          attach_parasite_json (GIMP_ITEM (layer),SMART_META,meta,TRUE);
        }
    }
  nc_cache_prune (image);
  gimp_image_undo_group_end (image);
  g_object_unref (render);
  r->doc->revision++;
  /* Replacing embeds a copy. The other document still needs its own save. */
  if (! replace)
    {
      gimp_image_clean_all (source->image);
      source->metadata_dirty = FALSE;
    }
  json_object_set_string_member (r->data, "version", next);
  json_object_set_int_member (r->data, "instances", targets->len);
  return TRUE;
}

/* Imported files keep their Photoshop source verbatim until the first edit.
 * The importer supplies a private staging file, never an external link. */
static gboolean
smart_attach (Request *r, GimpLayer *layer)
{
  const gchar *path = get_string (r->args, "path");
  const gchar *data;
  const gchar *id = get_string (r->args, "objectId");
  const gchar *version = get_string (r->args, "version");
  const gchar *format = get_string (r->args, "format");
  g_autoptr (GMappedFile) map = NULL;
  g_autoptr (GBytes) bytes = NULL;
  g_autofree gchar *hash = NULL;
  gint64 w, h;
  if (! path || ! id || ! version || ! g_uuid_string_is_valid (id) || ! g_uuid_string_is_valid (version) ||
      ! get_int (r->args, "sourceWidth", &w) || w < 1 || w > GIMP_MAX_IMAGE_SIZE ||
      ! get_int (r->args, "sourceHeight", &h) || h < 1 || h > GIMP_MAX_IMAGE_SIZE ||
      GIMP_IS_GROUP_LAYER (layer) || GIMP_IS_RASTERIZABLE (layer))
    return invalid (r, "objectId");
  map = g_mapped_file_new (path, FALSE, NULL);
  if (! map || g_mapped_file_get_length (map) < 12 || g_mapped_file_get_length (map) > MAX_BINARY)
    return invalid (r, "path");
  data = g_mapped_file_get_contents (map);
  if (! (((str_eq (format, "psd") || str_eq (format, "psb")) && ! memcmp (data, "8BPS", 4)) ||
         (str_eq (format, "png") && ! memcmp (data, "\211PNG\r\n\032\n", 8)) ||
         (str_eq (format, "jpg") && ! memcmp (data, "\377\330\377", 3))))
    return invalid (r, "format");
  bytes = g_mapped_file_get_bytes (map);
  gimp_image_undo_group_start (r->doc->image, GIMP_UNDO_GROUP_LAYER_ADD, "Embed placed file");
  hash = nc_cache_store (r->doc->image, bytes, TRUE);
  smart_store (GIMP_ITEM (layer), hash, id, version, format, w, h);
  nc_cache_prune (r->doc->image);
  if (smart_quad (r->args,(gdouble[8]){0})) smart_set_quad (GIMP_ITEM (layer),r->args);
  gimp_image_undo_group_end (r->doc->image);
  r->doc->revision++;
  return TRUE;
}

static gboolean
smart_command (Request *r)
{
  GimpLayer *layer = lookup_layer (r, "layerId");
  GimpItem *item = GIMP_ITEM (layer);
  GimpImage *image = r->doc->image;
  g_autoptr (JsonObject) meta = NULL;
  if (! layer) return FALSE;
  if (str_eq (r->command, "smart.attach")) return smart_attach (r, layer);
  meta = snapshot_parasite_json (item, SMART_META);
  if (! meta || ! get_string (meta, "id") || ! get_string (meta, "version") || ! get_string (meta, "format"))
    return fail (r, "INVALID_TARGET", "Select a Smart Object", "layerId");
  if (str_eq (r->command, "document.openSmart"))
    {
      GimpImage *source = smart_decode (r, item);
      if (! source) return FALSE;
      return register_document (r, source, gimp_object_get_name (item), FALSE, FALSE);
    }
  if (str_eq (r->command, "smart.bytes"))
    {
      const GimpParasite *p = nc_cache_find (item);
      guint32 size = 0;
      gconstpointer data = p ? gimp_parasite_get_data (p, &size) : NULL;
      if (! data || ! size || size > MAX_BINARY || str_eq (get_string (meta, "format"), "xcf"))
        return invalid (r, "layerId");
      r->pixels = g_memdup2 (data, size);
      r->length = size;
      json_object_set_string_member (r->data, "format", get_string (meta, "format"));
      return TRUE;
    }
  if (str_eq (r->command, "smart.copy"))
    {
      g_autofree gchar *id = g_uuid_string_random ();
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "New Smart Object via Copy");
      layer = gimp_next_duplicate_layer (layer);
      if (layer)
        {
          json_object_set_string_member (meta, "id", id);
          attach_parasite_json (GIMP_ITEM (layer), SMART_META, meta, TRUE);
        }
      gimp_image_undo_group_end (image);
      if (! layer) return fail (r, "FAILED", "Cannot copy Smart Object", "layerId");
    }
  else if (str_eq (r->command, "smart.rasterize"))
    {
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_DRAWABLE_MOD, "Rasterize Smart Object");
      gimp_item_parasite_detach (item, SMART_META, TRUE);
      nc_cache_prune (image);
      gimp_item_set_lock_content (item, FALSE, TRUE);
      gimp_image_undo_group_end (image);
    }
  else if (str_eq (r->command, "smart.resize"))
    {
      gint64 width, height, offset;
      gboolean placing=json_object_has_member (r->args,"quad");
      gint x, y, old_x, old_y;
      gdouble requested[8], current[8];
      gboolean same_quad = ! placing;
      g_autoptr (GimpImage) source = NULL;
      GimpLayer *render = NULL;
      if (! get_int (r->args, "width", &width) || ! get_int (r->args, "height", &height) ||
          width < 1 || height < 1 || width > GIMP_MAX_IMAGE_SIZE || height > GIMP_MAX_IMAGE_SIZE ||
          width * height > 100000000) return invalid (r, "width");
      if (placing && (! str_eq (get_string (meta,"format"),"xcf") || ! smart_quad (r->args, requested)))
        return invalid (r,"quad");
      if (layer_structure_locked (layer) || gimp_item_is_position_locked (item, NULL))
        return fail (r, "TARGET_LOCKED", "Position or parent group locked", "layerId");
      gimp_item_get_offset (item, &x, &y);
      old_x = x;
      old_y = y;
      if (json_object_has_member (r->args, "offsetX"))
        {
          if (! get_int (r->args, "offsetX", &offset) || offset < -32768 || offset > 32768)
            return invalid (r, "offsetX");
          x = (gint) offset;
        }
      if (json_object_has_member (r->args, "offsetY"))
        {
          if (! get_int (r->args, "offsetY", &offset) || offset < -32768 || offset > 32768)
            return invalid (r, "offsetY");
          y = (gint) offset;
        }
      if (placing)
        {
          if (! smart_quad (meta, current)) memcpy (current, smart_identity, sizeof current);
          same_quad = TRUE;
          for (gint i = 0; i < 8; i++)
            if (current[i] != requested[i]) same_quad = FALSE;
        }
      if (same_quad && x == old_x && y == old_y &&
          width == gimp_item_get_width (item) && height == gimp_item_get_height (item))
        {
          set_id (r->data, "layerId", "layer", gimp_item_get_id (item));
          return TRUE;
        }
      if (str_eq (get_string (meta, "format"), "xcf"))
        {
          source = smart_decode (r, item);
          if (! source) return FALSE;
          render = smart_render (source, image, "Embedded contents");
          if (! render) return fail (r, "FAILED", "Cannot resize Smart Object", "layerId");
        }
      gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_ITEM_SCALE, "Resize Smart Object");
      if (! same_quad) smart_set_quad (item,r->args);
      if (width!=gimp_item_get_width (item) || height!=gimp_item_get_height (item) ||
          x != old_x || y != old_y)
        gimp_item_scale (item, width, height, x, y, GIMP_INTERPOLATION_CUBIC, NULL);
      if (render)
        {
          smart_refresh (layer, render);
          g_object_unref (render);
        }
      gimp_image_undo_group_end (image);
    }
  else return invalid (r, "command");
  set_id (r->data, "layerId", "layer", gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}
