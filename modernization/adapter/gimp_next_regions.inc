/* SPDX-License-Identifier: GPL-3.0-or-later */
#define NC_SLICES "nc-web-slices-v1"

static gboolean
web_rect (GimpImage *image, JsonObject *o, GeglRectangle *bounds)
{
  gint64 x, y, w, h, q;
  const gchar *fmt = get_string (o,"format");
  if (! (str_eq (fmt,"png") || str_eq (fmt,"jpeg") || str_eq (fmt,"webp")) ||
      ! get_int (o,"quality",&q) || q < 1 || q > 100 ||
      ! get_int (o,"x",&x) || x < 0 || x >= gimp_image_get_width (image) ||
      ! get_int (o,"y",&y) || y < 0 || y >= gimp_image_get_height (image) ||
      ! get_int (o,"width",&w) || w < 1 || w > gimp_image_get_width (image) - x ||
      ! get_int (o,"height",&h) || h < 1 || h > gimp_image_get_height (image) - y)
    return FALSE;
  *bounds = (GeglRectangle) { x,y,w,h };
  return TRUE;
}

static JsonArray *
web_validated (GimpImage *image, JsonArray *list)
{
  g_autoptr (JsonArray) clean = json_array_new ();
  if (json_array_get_length (list) > 64) return NULL;
  for (guint i = 0; i < json_array_get_length (list); i++)
    {
      JsonObject *item;
      const gchar *keys[] = {"id","name","x","y","width","height","format","quality"};
      GeglRectangle b;
      JsonObject *o = comp_object (list,i);
      const gchar *name = o ? get_string (o,"name") : NULL;
      const gchar *id = o ? get_string (o,"id") : NULL;
      if (! name || ! *name || strlen (name) > 512 || ! id || ! *id ||
          strlen (id) > 128 || ! web_rect (image,o,&b))
        return NULL;
      for (guint j = 0; j < i; j++)
        if (str_eq (id,get_string (comp_object (list,j),"id"))) return NULL;
      item = json_object_new ();
      for (guint k = 0; k < G_N_ELEMENTS (keys); k++)
        json_object_set_member (item,keys[k],json_node_copy (json_object_get_member (o,keys[k])));
      json_array_add_object_element (clean,item);
    }
  return g_steal_pointer (&clean);
}

static JsonArray *
snapshot_slices (GimpImage *image)
{
  g_autoptr (JsonArray) list = document_list (image,NC_SLICES);
  JsonArray *clean = web_validated (image,list);
  return clean ? clean : json_array_new ();
}

static gboolean
save_slices (Request *r)
{
  JsonNode *node = json_object_get_member (r->args,"slices");
  g_autoptr (JsonArray) clean = NULL;
  if (! node || ! JSON_NODE_HOLDS_ARRAY (node)) return invalid (r,"slices");
  clean = web_validated (r->doc->image,json_node_get_array (node));
  if (! clean) return invalid (r,"slices");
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
  GeglRectangle b;
  gint index = -1;
  gboolean ok;
  if (! dest || ! g_path_is_absolute (dest) || g_file_test (dest,G_FILE_TEST_EXISTS) ||
      g_file_test (dest,G_FILE_TEST_IS_SYMLINK)) return invalid (r,"destPath");
  if (! web_rect (original->image,r->args,&b)) return invalid (r,"bounds");
  if (id)
    {
      GimpLayer *layer = find_layer (original->image,id);
      if (! layer || ! GIMP_IS_GROUP_LAYER (layer) || gimp_item_get_parent (GIMP_ITEM (layer)))
        return invalid (r,"layerId");
      index = gimp_item_get_index (GIMP_ITEM (layer));
    }
  temp.image = duplicate_with_comps (original->image);
  if (! temp.image) return fail (r,"FAILED","Cannot duplicate canvas","document");
  if (index >= 0)
    {
      GimpContainer *layers = gimp_image_get_layers (temp.image);
      for (gint i = 0; i < gimp_container_get_n_children (layers); i++)
        gimp_item_set_visible (GIMP_ITEM (gimp_container_get_child_by_index (layers,i)),i == index,FALSE);
    }
  sync_clipping_masks (temp.image);
  gimp_image_crop (temp.image,gimp_get_user_context (temp.image->gimp),GIMP_FILL_TRANSPARENT,
                   b.x,b.y,b.width,b.height,TRUE);
  gimp_pickable_flush (GIMP_PICKABLE (temp.image));
  r->doc = &temp;
  ok = export_image (r);
  r->doc = original;
  g_object_unref (temp.image);
  return ok;
}
