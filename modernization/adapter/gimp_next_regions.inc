/* SPDX-License-Identifier: GPL-3.0-or-later */

static JsonArray *
snapshot_slices (GimpImage *image)
{
  g_autoptr (JsonArray) list = document_list (image,NC_SLICES);
  return nc_web_slices (gimp_image_get_width (image), gimp_image_get_height (image), list, TRUE);
}

static gboolean
save_slices (Request *r)
{
  JsonNode *node = json_object_get_member (r->args,"slices");
  g_autoptr (JsonArray) old = document_list (r->doc->image, NC_SLICES);
  g_autoptr (JsonArray) clean = NULL;
  if (! node || ! JSON_NODE_HOLDS_ARRAY (node)) return invalid (r,"slices");
  clean = nc_web_merge (gimp_image_get_width (r->doc->image), gimp_image_get_height (r->doc->image),
                         old, json_node_get_array (node));
  if (! clean) return invalid (r,"slices");
  if (json_array_equal (old, clean)) return TRUE;
  document_store (r->doc->image,NC_SLICES,clean,TRUE);
  r->doc->revision++;
  return TRUE;
}

static gboolean
export_region (Request *r)
{
  Document temp = {0};
  Document *original = r->doc;
  const gchar *dest = get_string (r->args,"destPath");
  const gchar *id = get_string (r->args,"layerId");
  GeglRectangle b, frame;
  gboolean pad = FALSE;
  gint index = -1;
  gboolean ok;
  if (! dest || ! g_path_is_absolute (dest) || g_file_test (dest,G_FILE_TEST_EXISTS) ||
      g_file_test (dest,G_FILE_TEST_IS_SYMLINK)) return invalid (r,"destPath");
  if (id)
    {
      GimpLayer *layer = find_layer (original->image,id);
      gint64 x, y, w, h;
      if (! layer || ! GIMP_IS_GROUP_LAYER (layer) || gimp_item_get_parent (GIMP_ITEM (layer)))
        return invalid (r,"layerId");
      index = gimp_item_get_index (GIMP_ITEM (layer));
      /* Only the document's own board frame may cross the canvas edge.
       * Slices and arbitrary region requests still have to fit completely. */
      pad = gimp_item_parasite_find (GIMP_ITEM (layer), NC_BOARD) &&
            board_bounds (layer, &frame) &&
            get_int (r->args, "x", &x) && x == frame.x &&
            get_int (r->args, "y", &y) && y == frame.y &&
            get_int (r->args, "width", &w) && w == frame.width && w <= 32768 &&
            get_int (r->args, "height", &h) && h == frame.height && h <= 32768;
    }
  if (! nc_web_rect (gimp_image_get_width (original->image), gimp_image_get_height (original->image),
                     r->args, &b, pad)) return invalid (r,"bounds");
  temp.image = duplicate_with_comps (original->image);
  if (! temp.image) return fail (r,"FAILED","Cannot duplicate canvas","document");
  if (index >= 0)
    {
      GimpContainer *layers = gimp_image_get_layers (temp.image);
      for (gint i = 0; i < gimp_container_get_n_children (layers); i++)
        gimp_item_set_visible (GIMP_ITEM (gimp_container_get_child_by_index (layers,i)),i == index,FALSE);
    }
  sync_clipping_masks (temp.image);
  if (pad && !gegl_rectangle_equal (&b, &frame))
    {
      /* Group children can retain pixels beyond a crop. Bake only the visible
       * intersection before expanding this disposable copy for padding. */
      GList *merged = gimp_image_merge_visible_layers (temp.image,
                                                       gimp_get_user_context (temp.image->gimp),
                                                       GIMP_CLIP_TO_IMAGE, FALSE, TRUE, NULL);
      if (!merged)
        {
          g_object_unref (temp.image);
          return fail (r, "FAILED", "Cannot render artboard", "layerId");
        }
    }
  gimp_image_crop (temp.image,gimp_get_user_context (temp.image->gimp),GIMP_FILL_TRANSPARENT,
                   b.x,b.y,b.width,b.height,TRUE);
  if (pad && !gegl_rectangle_equal (&b, &frame))
    gimp_image_resize (temp.image, gimp_get_user_context (temp.image->gimp),
                       frame.width, frame.height, b.x - frame.x, b.y - frame.y, NULL);
  gimp_pickable_flush (GIMP_PICKABLE (temp.image));
  r->doc = &temp;
  ok = export_image (r);
  r->doc = original;
  g_object_unref (temp.image);
  return ok;
}
