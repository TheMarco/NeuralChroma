/* SPDX-License-Identifier: GPL-3.0-or-later
 * XCF tattoos identify layers across renames, reordering and save/open.
 * Store properties only. Restoring a comp never replaces artwork. */
#define NC_LAYER_COMPS "nc-layer-comps-v1"

static JsonArray *
document_list (GimpImage *image, const gchar *key)
{
  const GimpParasite *p = gimp_image_parasite_find (image,key);
  guint32 size;
  const gchar *data = p ? gimp_parasite_get_data (p,&size) : NULL;
  g_autoptr (JsonParser) parser = json_parser_new ();
  if (data && size && json_parser_load_from_data (parser,data,size,NULL) &&
      JSON_NODE_HOLDS_ARRAY (json_parser_get_root (parser)))
    return json_array_ref (json_node_get_array (json_parser_get_root (parser)));
  return json_array_new ();
}

static JsonArray *
comp_read (GimpImage *image)
{
  return document_list (image, NC_LAYER_COMPS);
}

static JsonObject *
comp_object (JsonArray *list, guint i)
{
  JsonNode *node = json_array_get_element (list,i);
  return JSON_NODE_HOLDS_OBJECT (node) ? json_node_get_object (node) : NULL;
}

static JsonArray *
snapshot_comps (GimpImage *image)
{
  g_autoptr (JsonArray) list = comp_read (image);
  JsonArray *result = json_array_new ();
  for (guint i = 0; i < json_array_get_length (list); i++)
    {
      JsonObject *entry = comp_object (list,i);
      if (! entry || ! get_string (entry,"id") || ! get_string (entry,"name")) continue;
      json_object_remove_member (entry,"layers");
      json_array_add_object_element (result,json_object_ref (entry));
    }
  return result;
}

static void
document_store (GimpImage *image, const gchar *key, JsonArray *list, gboolean undo)
{
  g_autoptr (JsonNode) root = json_node_new (JSON_NODE_ARRAY);
  g_autofree gchar *data = NULL;
  GimpParasite *p;

  if (! json_array_get_length (list))
    { gimp_image_parasite_detach (image,key,undo); return; }
  json_node_set_array (root,list);
  data = json_to_string (root,FALSE);
  p = gimp_parasite_new (key,GIMP_PARASITE_PERSISTENT | GIMP_PARASITE_UNDOABLE,
                         strlen (data),data);
  gimp_image_parasite_attach (image,p,undo);
  gimp_parasite_free (p);
}

static void
comp_write (GimpImage *image, JsonArray *list, gboolean undo)
{
  document_store (image, NC_LAYER_COMPS, list, undo);
}

/* Save the original offsets before a canvas operation. Rebase each
 * alternative position on the layer's actual new origin, so that clipping,
 * odd-size rotations and group rounding match the pixels GIMP produced. */
typedef struct
{
  gint      x, y;
  GimpItem *current; /* borrowed after the canvas operation */
} CompOrigin;

static GHashTable *
comp_origins (GimpImage *image)
{
  g_autoptr (GList) layers = NULL;
  GHashTable *origins;

  if (! gimp_image_parasite_find (image, NC_LAYER_COMPS)) return NULL;
  origins = g_hash_table_new_full (g_direct_hash, g_direct_equal, NULL, g_free);
  layers = gimp_image_get_layer_list (image);
  for (GList *l = layers; l; l = l->next)
    {
      GimpItem *item = l->data;
      CompOrigin *origin = g_new0 (CompOrigin, 1);

      gimp_item_get_offset (item, &origin->x, &origin->y);
      g_hash_table_insert (origins, GUINT_TO_POINTER (gimp_item_get_tattoo (item)), origin);
    }
  return origins;
}

static void
comp_transform_positions (GimpImage *image, GHashTable *origins,
                          double xx, double xy, double yx, double yy)
{
  g_autoptr (JsonArray) list = comp_read (image);
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  gboolean changed = FALSE;

  /* Index the surviving items once, not one tree walk per comp row. */
  for (GList *l = layers; l; l = l->next)
    {
      CompOrigin *old = g_hash_table_lookup (origins, GUINT_TO_POINTER (gimp_item_get_tattoo (l->data)));
      if (old) old->current = l->data;
    }
  for (guint i = 0; i < json_array_get_length (list); i++)
    {
      JsonObject *entry = comp_object (list, i);
      JsonNode *node = entry ? json_object_get_member (entry, "layers") : NULL;
      JsonArray *rows;
      gboolean position;

      if (! node || ! JSON_NODE_HOLDS_ARRAY (node) ||
          ! get_bool (entry, "position", &position) || ! position)
        continue;
      rows = json_node_get_array (node);
      for (guint j = 0; j < json_array_get_length (rows); j++)
        {
          JsonObject *row = comp_object (rows, j);
          gint64 tattoo, x, y, nx, ny;
          CompOrigin *old;
          gint ox, oy;

          if (! row || ! get_int (row, "tattoo", &tattoo) || tattoo <= 0 || tattoo > G_MAXUINT32 ||
              ! get_int (row, "x", &x) || ! get_int (row, "y", &y) ||
              x < -GIMP_MAX_IMAGE_SIZE || x > GIMP_MAX_IMAGE_SIZE ||
              y < -GIMP_MAX_IMAGE_SIZE || y > GIMP_MAX_IMAGE_SIZE)
            continue;
          old = g_hash_table_lookup (origins, GUINT_TO_POINTER (tattoo));
          if (! old || ! old->current) continue;
          gimp_item_get_offset (old->current, &ox, &oy);
          nx = CLAMP (ox + RINT (xx*x + xy*y) - RINT (xx*old->x + xy*old->y),
                      -GIMP_MAX_IMAGE_SIZE, GIMP_MAX_IMAGE_SIZE);
          ny = CLAMP (oy + RINT (yx*x + yy*y) - RINT (yx*old->x + yy*old->y),
                      -GIMP_MAX_IMAGE_SIZE, GIMP_MAX_IMAGE_SIZE);
          if (nx == x && ny == y) continue;
          json_object_set_int_member (row, "x", nx);
          json_object_set_int_member (row, "y", ny);
          changed = TRUE;
        }
    }
  if (changed) comp_write (image, list, TRUE);
}

/* gimp_image_duplicate assigns fresh tattoos, including reusing values
 * that belonged to a deleted layer in the source document. Match the
 * identical copied layer trees before letting the user edit the copy. */
static GimpImage *
duplicate_with_comps (GimpImage *image)
{
  GimpImage *copy = gimp_image_duplicate (image);
  g_autoptr (JsonArray) comps = comp_read (image);
  g_autoptr (GHashTable) map = NULL;
  g_autoptr (GList) originals = NULL, copies = NULL;
  GList *a,*b;

  if (! copy || ! json_array_get_length (comps)) return copy;
  originals = gimp_image_get_layer_list (image);
  copies = gimp_image_get_layer_list (copy);
  map = g_hash_table_new (g_direct_hash,g_direct_equal);
  for (a = originals, b = copies; a && b; a = a->next, b = b->next)
    g_hash_table_insert (map,GUINT_TO_POINTER (gimp_item_get_tattoo (a->data)),
                        GUINT_TO_POINTER (gimp_item_get_tattoo (b->data)));
  if (a || b) { g_object_unref (copy); return NULL; }
  for (guint i = 0; i < json_array_get_length (comps); i++)
    {
      JsonObject *comp = comp_object (comps,i);
      JsonNode *node = comp ? json_object_get_member (comp,"layers") : NULL;
      JsonArray *rows;
      if (! node || ! JSON_NODE_HOLDS_ARRAY (node)) continue;
      rows = json_node_get_array (node);
      for (guint j = json_array_get_length (rows); j > 0; j--)
        {
          JsonObject *row = comp_object (rows,j-1);
          gint64 old;
          gpointer replacement = row && get_int (row,"tattoo",&old) ?
                                 g_hash_table_lookup (map,GUINT_TO_POINTER (old)) : NULL;
          if (! replacement) json_array_remove_element (rows,j-1);
          else json_object_set_int_member (row,"tattoo",GPOINTER_TO_UINT (replacement));
        }
    }
  comp_write (copy,comps,FALSE);
  return copy;
}

static void
comp_capture (GimpImage *image, JsonObject *comp)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  JsonArray *records = json_array_new ();
  for (GList *l = layers; l; l = l->next)
    {
      GimpItem *item = l->data;
      GimpLayer *layer = GIMP_LAYER (item);
      JsonObject *row = json_object_new ();
      const gchar *mode = NULL;
      gint x,y;
      gimp_item_get_offset (item,&x,&y);
      gimp_enum_get_value (GIMP_TYPE_LAYER_MODE,gimp_layer_get_mode (layer),NULL,&mode,NULL,NULL);
      json_object_set_int_member (row,"tattoo",gimp_item_get_tattoo (item));
      json_object_set_boolean_member (row,"visible",gimp_item_get_visible (item));
      json_object_set_int_member (row,"x",x);
      json_object_set_int_member (row,"y",y);
      json_object_set_double_member (row,"opacity",gimp_layer_get_opacity (layer));
      json_object_set_string_member (row,"mode",mode);
      json_object_set_int_member (row,"blendSpace",gimp_layer_get_blend_space (layer));
      json_object_set_int_member (row,"compositeSpace",gimp_layer_get_composite_space (layer));
      json_object_set_int_member (row,"composite",gimp_layer_get_composite_mode (layer));
      if (gimp_layer_get_mask (layer))
        json_object_set_boolean_member (row,"mask",gimp_layer_get_apply_mask (layer));
      json_array_add_object_element (records,row);
    }
  json_object_set_array_member (comp,"layers",records);
}

static gboolean
comp_enum (JsonObject *row, const gchar *key, GType type, gint *value)
{
  gint64 v;
  if (! get_int (row,key,&v) || v < 0 || v > G_MAXINT ||
      ! gimp_enum_get_value (type,v,NULL,NULL,NULL,NULL)) return FALSE;
  *value = v;
  return TRUE;
}

static gboolean
comp_recall (Request *r, JsonObject *comp, gboolean compare_only, gboolean *changed_out)
{
  GimpImage *image = r->doc->image;
  JsonNode *node = json_object_get_member (comp,"layers");
  JsonArray *records;
  g_autoptr (GList) layers = NULL;
  g_autoptr (GHashTable) by_tattoo = NULL;
  gboolean visibility, position, appearance;
  gboolean changed = FALSE;
  guint missing = 0;

  if (! node || ! JSON_NODE_HOLDS_ARRAY (node) ||
      ! get_bool (comp,"visibility",&visibility) || ! get_bool (comp,"position",&position) ||
      ! get_bool (comp,"appearance",&appearance)) return invalid (r,"compId");
  records = json_node_get_array (node);
  layers = gimp_image_get_layer_list (image);
  by_tattoo = g_hash_table_new (g_direct_hash, g_direct_equal);
  for (GList *l = layers; l; l = l->next)
    g_hash_table_insert (by_tattoo, GUINT_TO_POINTER (gimp_item_get_tattoo (l->data)), l->data);
  /* Preflight every affected layer before making any change. Group
   * offsets follow their children, so translate leaf layers only. */
  for (gint pass = 0; pass < 2; pass++)
    {
      if (pass && (compare_only || ! changed)) break;
      if (pass) gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Apply Layer Comp");
      for (guint i = 0; i < json_array_get_length (records); i++)
        {
          JsonObject *row = comp_object (records,i);
          GimpLayer *layer;
          GimpItem *item;
          gboolean visible, mask = FALSE;
          gint64 tattoo, x, y;
          gint ox,oy,mode,blend,space,composite;
          gdouble opacity;

          if (! row || ! get_int (row,"tattoo",&tattoo) || tattoo <= 0 || tattoo > G_MAXUINT32)
            return invalid (r,"compId");
          layer = g_hash_table_lookup (by_tattoo, GUINT_TO_POINTER (tattoo));
          if (! layer) { if (! pass) missing++; continue; }
          item = GIMP_ITEM (layer);
          gimp_item_get_offset (item,&ox,&oy);
          if (! get_bool (row,"visible",&visible) ||
              ! get_int (row,"x",&x) || ! get_int (row,"y",&y) ||
              x < -GIMP_MAX_IMAGE_SIZE || x > GIMP_MAX_IMAGE_SIZE ||
              y < -GIMP_MAX_IMAGE_SIZE || y > GIMP_MAX_IMAGE_SIZE ||
              ! get_number (row,"opacity",&opacity) || opacity < 0 || opacity > 1 ||
              ! enum_by_nick (GIMP_TYPE_LAYER_MODE,get_string (row,"mode"),&mode) ||
              ! (gimp_layer_mode_get_context (mode) & (GIMP_IS_GROUP_LAYER (layer) ?
                  GIMP_LAYER_MODE_CONTEXT_GROUP : GIMP_LAYER_MODE_CONTEXT_LAYER)) ||
              ! comp_enum (row,"blendSpace",GIMP_TYPE_LAYER_COLOR_SPACE,&blend) ||
              ! comp_enum (row,"compositeSpace",GIMP_TYPE_LAYER_COLOR_SPACE,&space) ||
              ! comp_enum (row,"composite",GIMP_TYPE_LAYER_COMPOSITE_MODE,&composite))
            return invalid (r,"compId");
          if (! pass)
            {
              gboolean show = visibility && visible != gimp_item_get_visible (item);
              gboolean move = position && ! GIMP_IS_GROUP_LAYER (layer) && (x != ox || y != oy);

              if (! compare_only &&
                  ((show && gimp_item_is_visibility_locked (item,NULL)) ||
                   (move && gimp_item_is_position_locked (item,NULL))))
                return fail (r,"LOCKED","Unlock layer visibility or position before applying this comp","compId");

              /* XCF stores layer opacity as a float. Loading a project
               * must not make the matching comp different by rounding. */
              changed |= show || move ||
                (appearance &&
                 ((gfloat) opacity != (gfloat) gimp_layer_get_opacity (layer) ||
                  (compare_only && json_object_has_member (row,"mask") !=
                   (gimp_layer_get_mask (layer) != NULL)) ||
                  mode != (gint) gimp_layer_get_mode (layer) ||
                  (gimp_layer_mode_is_blend_space_mutable (mode) &&
                   blend != (gint) gimp_layer_get_blend_space (layer)) ||
                  (gimp_layer_mode_is_composite_space_mutable (mode) &&
                   space != (gint) gimp_layer_get_composite_space (layer)) ||
                  (gimp_layer_mode_is_composite_mode_mutable (mode) &&
                   composite != (gint) gimp_layer_get_composite_mode (layer)) ||
                  (gimp_layer_get_mask (layer) && get_bool (row,"mask",&mask) &&
                   mask != gimp_layer_get_apply_mask (layer))));
              continue;
            }
          if (visibility && visible != gimp_item_get_visible (item)) gimp_item_set_visible (item,visible,TRUE);
          if (position && ! GIMP_IS_GROUP_LAYER (layer) && (x != ox || y != oy))
            gimp_item_translate (item,x-ox,y-oy,TRUE);
          if (appearance)
            {
              if ((gfloat) opacity != (gfloat) gimp_layer_get_opacity (layer))
                gimp_layer_set_opacity (layer,opacity,TRUE);
              gimp_layer_set_mode (layer,mode,TRUE);
              if (gimp_layer_mode_is_blend_space_mutable (mode)) gimp_layer_set_blend_space (layer,blend,TRUE);
              if (gimp_layer_mode_is_composite_space_mutable (mode)) gimp_layer_set_composite_space (layer,space,TRUE);
              if (gimp_layer_mode_is_composite_mode_mutable (mode)) gimp_layer_set_composite_mode (layer,composite,TRUE);
              if (gimp_layer_get_mask (layer) && get_bool (row,"mask",&mask))
                gimp_layer_set_apply_mask (layer,mask,TRUE);
            }
        }
    }
  if (compare_only)
    {
      /* Updates also record added/deleted layers. Reordering or editing
       * a property that the comp ignores does not change its meaning. */
      *changed_out = changed || missing || g_hash_table_size (by_tattoo) != json_array_get_length (records);
      return TRUE;
    }
  if (changed) gimp_image_undo_group_end (image);
  if (changed_out) *changed_out = changed;
  json_object_set_int_member (r->data,"missingLayers",missing);
  return TRUE;
}

static gboolean
layer_comp_command (Request *r)
{
  GimpImage *image = r->doc->image;
  g_autoptr (JsonArray) list = comp_read (image);
  const gchar *action = get_string (r->args,"action");
  const gchar *id = get_string (r->args,"compId");
  const gchar *name = get_string (r->args,"name");
  gboolean create = str_eq (action,"create");
  gboolean update = str_eq (action,"update");
  gboolean rename = str_eq (action,"rename");
  gboolean apply = str_eq (action,"apply");
  gboolean remove = str_eq (action,"delete");
  JsonObject *entry = NULL;
  guint index = 0;

  if (! create && ! update && ! rename && ! apply && ! remove) return invalid (r,"action");
  if ((create || rename) && ! valid_name (name)) return invalid (r,"name");
  for (guint i = 0; i < json_array_get_length (list); i++)
    {
      JsonObject *other = comp_object (list,i);
      if (! other) continue;
      if (! create && id && str_eq (id,get_string (other,"id"))) { entry = other; index = i; }
      else if ((create || rename) && str_eq (name,get_string (other,"name")))
        return fail (r,"INVALID_ARGUMENT","Choose a different comp name","name");
    }
  if (! create && ! entry) return fail (r,"INVALID_TARGET","Layer comp is unavailable","compId");
  if (create)
    {
      g_autofree gchar *uuid = g_uuid_string_random ();
      entry = json_object_new ();
      json_object_set_string_member (entry,"id",uuid);
      json_array_add_object_element (list,entry);
    }
  if (! remove) json_object_set_string_member (r->data,"compId",get_string (entry,"id"));
  if (rename && str_eq (name,get_string (entry,"name"))) return TRUE;
  if (create || rename) json_object_set_string_member (entry,"name",name);
  if (create || update)
    {
      const gchar *options[] = {"visibility","position","appearance"};
      gboolean any = FALSE, options_changed = FALSE;
      for (guint i = 0; i < G_N_ELEMENTS (options); i++)
        {
          gboolean enabled, previous = TRUE;
          if (update) get_bool (entry,options[i],&previous);
          enabled = previous;
          if (json_object_has_member (r->args,options[i]) && ! get_bool (r->args,options[i],&enabled))
            return invalid (r,options[i]);
          json_object_set_boolean_member (entry,options[i],enabled);
          any |= enabled;
          options_changed |= enabled != previous;
        }
      if (! any) return invalid (r,"visibility");
      if (update && ! options_changed)
        {
          gboolean changed;
          if (! comp_recall (r,entry,TRUE,&changed)) return FALSE;
          if (! changed) return TRUE;
        }
      comp_capture (image,entry);
    }
  if (apply)
    {
      gboolean applied;
      if (! comp_recall (r,entry,FALSE,&applied)) return FALSE;
      if (! applied) return TRUE;
    }
  else
    {
      if (remove) json_array_remove_element (list,index);
      gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,
                                  create ? "New Layer Comp" : remove ? "Delete Layer Comp" :
                                  rename ? "Rename Layer Comp" : "Update Layer Comp");
      comp_write (image,list,TRUE);
      gimp_image_undo_group_end (image);
    }
  r->doc->revision++;
  return TRUE;
}
