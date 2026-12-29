/* SPDX-License-Identifier: GPL-3.0-or-later
 * Stable XCF links survive renaming, duplication and image reopen. */
static GimpItem *
linked_path (GimpItem *item)
{
  const gchar *uid = parasite_string (item, NC_VECTOR);
  if (uid)
    {
      g_autoptr (GList) paths = gimp_image_get_path_list (gimp_item_get_image (item));
      for (GList *p = paths; p; p = p->next)
        if (str_eq (uid, parasite_string (p->data, NC_VECTOR))) return p->data;
    }
  return NULL;
}

/* Extra contours have stable identifiers, independent of path display names
 * and transient item IDs after reopening the image. */
static JsonArray *
vector_parts (GimpItem *mask)
{
  g_autoptr (JsonObject) meta=snapshot_parasite_json (mask,NC_PARTS);
  g_autoptr (GList) paths=NULL;
  JsonArray *list=json_array_new ();
  JsonNode *node=meta?json_object_get_member (meta,"parts"):NULL;
  if (node && JSON_NODE_HOLDS_ARRAY (node))
    {
      JsonArray *src=json_node_get_array (node);
      paths=gimp_image_get_path_list (gimp_item_get_image (mask));
      for (guint j=0;j<MIN (json_array_get_length (src),15);j++)
        {
          JsonObject *part=comp_object (src,j);
          const gchar *uid=part?get_string (part,"uid"):NULL;
          const gchar *op=part?get_string (part,"op"):NULL;
          JsonObject *entry=json_object_new ();
          if (uid && op)
            {
              json_object_set_string_member (entry,"op",op);
              for (GList *p=paths;p;p=p->next)
                if (str_eq (uid,parasite_string (p->data,NC_VECTOR)))
                  { set_id (entry,"pathId","path",gimp_item_get_id (p->data)); break; }
            }
          json_array_add_object_element (list,entry);
        }
    }
  return list;
}

static gboolean
mask_has_path (GimpItem *mask,GimpItem *path)
{
  g_autoptr (JsonArray) parts=NULL;
  if (linked_path (mask)==path) return TRUE;
  if (! gimp_item_parasite_find (mask,NC_PARTS)) return FALSE;
  parts=vector_parts (mask);
  for (guint i=0;i<json_array_get_length (parts);i++)
    if (parse_id (get_string (comp_object (parts,i),"pathId"),"path-")==gimp_item_get_id (path))
      return TRUE;
  return FALSE;
}

static gboolean
path_in_use (GimpImage *image, GimpItem *path)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  for (GList *p = layers; p; p = p->next)
    {
      GimpLayerMask *mask = gimp_layer_get_mask (p->data);
      if ((mask && mask_has_path (GIMP_ITEM (mask),path)) || linked_path (p->data) == path) return TRUE;
    }
  return FALSE;
}

static void
link_path (GimpItem *item, GimpItem *path)
{
  const gchar *uid = parasite_string (path, NC_VECTOR);
  g_autofree gchar *fresh = NULL;
  if (! uid)
    {
      uid = fresh = g_uuid_string_random ();
      attach_uid (path, NC_VECTOR, uid, TRUE);
    }
  attach_uid (item, NC_VECTOR, uid, TRUE);
}

static void
render_part (GimpLayerMask *mask, GimpPath *path,GimpChannelOps op)
{
  GimpScanConvert *scan = gimp_scan_convert_new ();
  gint x, y;
  gimp_item_get_offset (GIMP_ITEM (mask), &x, &y);
  gimp_scan_convert_add_bezier (scan,gimp_path_get_bezier (path));
  gimp_channel_select_scan_convert (GIMP_CHANNEL (mask),"Render Vector Mask",scan,-x,-y,
                                    op,TRUE,FALSE,0,0,TRUE);
  gimp_scan_convert_free (scan);
}

static void
render_contour (GimpLayerMask *mask,GimpPath *path)
{
  GimpItem *item=GIMP_ITEM (mask);
  GimpImage *image=gimp_item_get_image (item);
  g_autoptr (JsonArray) parts=vector_parts (item);
  if (! path) return;
  render_part (mask,path,GIMP_CHANNEL_OP_REPLACE);
  for (guint i=0;i<json_array_get_length (parts);i++)
    {
      JsonObject *p=comp_object (parts,i);
      const gchar *op=get_string (p,"op");
      gint id=parse_id (get_string (p,"pathId"),"path-");
      GimpItem *part=id?gimp_item_get_by_id (image->gimp,id):NULL;
      if (GIMP_IS_PATH (part))
        render_part (mask,GIMP_PATH (part),str_eq (op,"add")?GIMP_CHANNEL_OP_ADD:
                     str_eq (op,"subtract")?GIMP_CHANNEL_OP_SUBTRACT:GIMP_CHANNEL_OP_INTERSECT);
    }
}

#include "gimp_next_layout.inc"

static gboolean
path_design (Request *r)
{
  GimpImage *image = r->doc->image;
  gint id = parse_id (get_string (r->args,"pathId"),"path-");
  GimpItem *path = id ? gimp_item_get_by_id (image->gimp,id) : NULL;
  gboolean mask_op = str_eq (r->command,"path.vectorMask");
  gboolean unlink = mask_op && str_eq (get_string (r->args,"action"),"unlink");
  GimpStroke *stroke = NULL;
  gboolean closed = FALSE;
  g_autoptr (GArray) points = NULL;

  if (! unlink)
    {
      if (! GIMP_IS_PATH (path) || gimp_item_get_image (path) != image || ! gimp_item_is_attached (path))
        return fail (r,"INVALID_TARGET","Choose a path in this document","pathId");
      stroke = gimp_path_stroke_get_next (GIMP_PATH (path),NULL);
      if (! stroke || gimp_path_stroke_get_next (GIMP_PATH (path),stroke) || ! GIMP_IS_BEZIER_STROKE (stroke))
        return fail (r,"INVALID_TARGET","Choose a single Bezier contour","pathId");
      points = gimp_stroke_control_points_get (stroke,&closed);
      if (! points || points->len < 6 || points->len > 1500 || points->len % 3) return invalid (r,"pathId");
    }

  if (str_eq (r->command,"path.geometry"))
    {
      JsonArray *list = json_array_new ();
      const gchar *keys[6] = {"handleInX","handleInY","x","y","handleOutX","handleOutY"};
      for (guint i = 0; i < points->len; i += 3)
        {
          JsonObject *point = json_object_new ();
          for (guint j = 0; j < 3; j++)
            {
              GimpAnchor a = g_array_index (points,GimpAnchor,i+j);
              json_object_set_double_member (point,keys[2*j],a.position.x);
              json_object_set_double_member (point,keys[2*j+1],a.position.y);
            }
          json_array_add_object_element (list,point);
        }
      json_object_set_boolean_member (r->data,"closed",closed);
      json_object_set_array_member (r->data,"points",list);
      return TRUE;
    }

  if (mask_op)
    {
      GimpLayer *layer = lookup_layer (r,"layerId");
      GimpLayerMask *mask;
      if (! layer) return FALSE;
      mask = gimp_layer_get_mask (layer);
      if (unlink)
        {
          if (! mask || ! parasite_string (GIMP_ITEM (mask),NC_VECTOR)) return invalid (r,"layerId");
          gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Unlink Vector Mask");
          if (gimp_item_parasite_find (GIMP_ITEM (mask),NC_PARTS))
            gimp_item_parasite_detach (GIMP_ITEM (mask),NC_PARTS,TRUE);
          gimp_item_parasite_detach (GIMP_ITEM (mask),NC_VECTOR,TRUE);
          gimp_item_set_lock_content (GIMP_ITEM (mask),FALSE,TRUE);
        }
      else if (str_eq (get_string (r->args,"action"),"combine"))
        {
          const gchar *op=get_string (r->args,"operation");
          GimpItem *base=mask?linked_path (GIMP_ITEM (mask)):NULL;
          g_autoptr (JsonObject) meta=NULL;
          JsonArray *parts;
          JsonObject *part;
          const gchar *uid=parasite_string (path,NC_VECTOR);
          g_autofree gchar *fresh=NULL;
          if (! base || ! closed || points->len<9 || mask_has_path (GIMP_ITEM (mask),path))
            return invalid (r,"pathId");
          if (gimp_item_is_content_locked (GIMP_ITEM (layer),NULL) && ! gimp_item_parasite_find (GIMP_ITEM (layer),NC_FILL_META))
            return fail (r,"TARGET_LOCKED","The layer is locked","layerId");
          if (! str_eq (op,"add") && ! str_eq (op,"subtract") && ! str_eq (op,"intersect")) return invalid (r,"operation");
          meta=snapshot_parasite_json (GIMP_ITEM (mask),NC_PARTS);
          if (! meta)
            {
              meta=json_object_new ();
              json_object_set_array_member (meta,"parts",json_array_new ());
            }
          if (! json_object_has_member (meta,"parts") ||
              ! JSON_NODE_HOLDS_ARRAY (json_object_get_member (meta,"parts"))) return invalid (r,"layerId");
          parts=json_object_get_array_member (meta,"parts");
          if (json_array_get_length (parts)>=15) return fail (r,"INVALID_ARGUMENT","A mask can use up to 16 paths","pathId");
          gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Combine Vector Paths");
          if (! uid)
            {
              uid=fresh=g_uuid_string_random ();
              attach_uid (path,NC_VECTOR,uid,TRUE);
            }
          part=json_object_new ();
          json_object_set_string_member (part,"uid",uid);
          json_object_set_string_member (part,"op",op);
          json_array_add_object_element (parts,part);
          attach_parasite_json (GIMP_ITEM (mask),NC_PARTS,meta,TRUE);
          render_contour (mask,GIMP_PATH (base));
        }
      else
        {
          GError *error = NULL;
          gboolean wrap=str_eq (get_string (r->args,"action"),"wrap");
          if (! wrap && ! str_eq (get_string (r->args,"action"),"link")) return invalid (r,"action");
          if (! closed || points->len < 9)
            return fail (r,"INVALID_TARGET","Close a path with at least three anchors first","pathId");
          if (mask && !wrap) return fail (r,"INVALID_TARGET","This layer already has a mask","layerId");
          if (!wrap && gimp_next_mask_locked (layer)) return fail (r,"TARGET_LOCKED","Layer is locked","layerId");
          if (wrap && gimp_item_is_position_locked (GIMP_ITEM (layer),NULL))
            return fail (r,"TARGET_LOCKED","Layer position is locked","layerId");
          gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Link Vector Mask");
          if (wrap)
            {
              GimpLayer *group=gimp_group_layer_new (image);
              gimp_object_set_name (GIMP_OBJECT (group),"Vector mask");
              if (! gimp_image_add_layer (image,group,gimp_layer_get_parent (layer),gimp_item_get_index (GIMP_ITEM (layer)),TRUE))
                {
                  g_object_unref (group);
                  gimp_image_undo_group_end (image);
                  return invalid (r,"layerId");
                }
              if (! gimp_image_reorder_item (image,GIMP_ITEM (layer),GIMP_ITEM (group),0,TRUE,"Mask layer"))
                {
                  gimp_image_undo_group_end (image);
                  replay_history_step (image,FALSE);
                  return invalid (r,"layerId");
                }
              layer=group;
              set_id (r->data,"layerId","layer",gimp_item_get_id (GIMP_ITEM (layer)));
            }
          mask = gimp_layer_create_mask (layer,GIMP_ADD_MASK_BLACK,NULL);
          if (! mask || ! gimp_layer_add_mask (layer,mask,FALSE,TRUE,&error))
            {
              gimp_image_undo_group_end (image);
              if (wrap) replay_history_step (image,FALSE);
              return native_error (r,error,"layerId");
            }
          link_path (GIMP_ITEM (mask),path);
          render_contour (mask,GIMP_PATH (path));
          gimp_item_set_lock_content (GIMP_ITEM (mask),TRUE,TRUE);
        }
    }
  else
    {
      g_autoptr (GList) layers = gimp_image_get_layer_list (image);
      GimpStroke *replacement = NULL;
      if (gimp_item_is_content_locked (path,NULL)) return fail (r,"TARGET_LOCKED","Path is locked","pathId");
      for (GList *p = layers; p; p = p->next)
        {
          GimpLayerMask *mask = gimp_layer_get_mask (p->data);
          if (! mask || ! mask_has_path (GIMP_ITEM (mask),path)) continue;
          if (! get_bool (r->args,"closed",&closed) || ! closed)
            return fail (r,"INVALID_TARGET","A linked mask must stay closed","closed");
          if (gimp_item_is_content_locked (p->data,NULL) && ! gimp_item_parasite_find (p->data,NC_FILL_META))
            return fail (r,"TARGET_LOCKED","A linked layer is locked","pathId");
        }
      if (! read_contour (r,&replacement)) return FALSE;
      if (get_bool (r->args,"closed",&closed) && closed && json_array_get_length (json_object_get_array_member (r->args,"points")) < 3)
        { g_object_unref (replacement); return invalid (r,"points"); }
      gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Edit Path");
      gimp_image_undo_push_path_mod (image,"Edit Path",GIMP_PATH (path));
      gimp_path_freeze (GIMP_PATH (path));
      gimp_path_stroke_remove (GIMP_PATH (path),stroke);
      gimp_path_stroke_add (GIMP_PATH (path),replacement);
      gimp_path_thaw (GIMP_PATH (path));
      g_object_unref (replacement);
      for (GList *p = layers; p; p = p->next)
        {
          GimpLayerMask *mask = gimp_layer_get_mask (p->data);
          if (mask && mask_has_path (GIMP_ITEM (mask),path)) render_contour (mask,GIMP_PATH (linked_path (GIMP_ITEM (mask))));
          if (linked_path (p->data) == path)
            {
              g_autoptr (JsonObject) config = snapshot_parasite_json (p->data,NC_PATH_TYPE);
              if (config && ! render_path_type (p->data,GIMP_PATH (path),config,TRUE))
                {
                  gimp_image_undo_group_end (image);
                  gimp_image_undo (image);
                  return fail (r,"INVALID_TARGET","Cannot render linked type","pathId");
                }
            }
        }
    }
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

static gboolean
export_comp (Request *r)
{
  const gchar *id = get_string (r->args,"compId");
  const gchar *dest = get_string (r->args,"destPath");
  Document temp = {0};
  g_autoptr (JsonArray) list = NULL;
  gboolean ok = FALSE;
  if (! dest || ! g_path_is_absolute (dest) || g_file_test (dest,G_FILE_TEST_EXISTS) ||
      g_file_test (dest,G_FILE_TEST_IS_SYMLINK))
    return fail (r,"INVALID_ARGUMENT","Choose an unused absolute export path","destPath");
  if (! id) return invalid (r,"compId");
  temp.image = duplicate_with_comps (r->doc->image);
  if (! temp.image) return fail (r,"FAILED","Cannot prepare comp copy","compId");
  list = comp_read (temp.image);
  for (guint i = 0; i < json_array_get_length (list); i++)
    {
      JsonObject *comp = comp_object (list,i);
      if (comp && str_eq (id,get_string (comp,"id")))
        {
          Document *original = r->doc;
          r->doc = &temp;
          if (comp_recall (r,comp,FALSE,NULL))
            {
              sync_clipping_masks (temp.image);
              gimp_pickable_flush (GIMP_PICKABLE (temp.image));
              ok = export_image (r);
            }
          r->doc = original;
          break;
        }
    }
  g_object_unref (temp.image);
  return ok || r->error ? ok : invalid (r,"compId");
}

static JsonArray *
snapshot_styles (GimpImage *image)
{
  g_autoptr (JsonArray) list = document_list (image,NC_TYPE);
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  JsonArray *out = json_array_new ();
  for (guint i = 0; i < MIN (256,json_array_get_length (list)); i++)
    {
      JsonObject *style = comp_object (list,i);
      guint count = 0;
      if (! style || ! get_string (style,"id") || ! get_string (style,"font") ||
          ! get_string (style,"name") || ! get_string (style,"kind")) continue;
      for (GList *p = layers; p; p = p->next)
        if (str_eq (get_string (style,"id"),parasite_string (p->data,NC_TYPE))) count++;
      json_object_set_int_member (style,"linkedCount",count);
      json_array_add_object_element (out,json_object_ref (style));
    }
  return out;
}

static void
copy_type (JsonObject *dest, JsonObject *src, gboolean paragraph)
{
  const gchar *keys[] = {"font","fontSize","colorHex","letterSpacing","lineSpacing","justify"};
  for (guint i = 0; i < (paragraph ? 6 : 4); i++)
    if (json_object_has_member (src,keys[i]))
      json_object_set_member (dest,keys[i],json_node_copy (json_object_get_member (src,keys[i])));
}

static gboolean
type_style (Request *r)
{
  GimpImage *image = r->doc->image;
  JsonObject *args = r->args, *style = NULL;
  const gchar *action = get_string (args,"action"), *name = get_string (args,"name");
  const gchar *kind = get_string (args,"kind"), *id = get_string (args,"styleId");
  gboolean create = str_eq (action,"create"), update = str_eq (action,"update");
  gboolean apply = str_eq (action,"apply"), detach = str_eq (action,"detach");
  gboolean rename = str_eq (action,"rename"), remove = str_eq (action,"delete");
  g_autoptr (JsonArray) list = document_list (image,NC_TYPE);
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  g_autoptr (JsonObject) props = json_object_new ();
  g_autofree gchar *uid = NULL;
  GimpLayer *source = NULL;
  guint index = 0;

  if (! (create || update || apply || detach || rename || remove)) return invalid (r,"action");
  if ((create || rename) && ! valid_name (name)) return invalid (r,"name");
  if (create || update || apply || detach)
    {
      source = lookup_layer (r,"layerId");
      if (! source) return FALSE;
      if (! gimp_item_is_text_layer (GIMP_ITEM (source))) return invalid (r,"layerId");
      if (gimp_item_is_content_locked (GIMP_ITEM (source),NULL))
        return fail (r,"TARGET_LOCKED","Text is locked","layerId");
    }
  if (detach)
    {
      if (! parasite_string (GIMP_ITEM (source),NC_TYPE)) return invalid (r,"layerId");
      gimp_item_parasite_detach (GIMP_ITEM (source),NC_TYPE,TRUE);
      r->doc->revision++;
      return TRUE;
    }
  if (create)
    {
      if (json_array_get_length (list) >= 256) return invalid (r,"name");
      if (! str_eq (kind,"character") && ! str_eq (kind,"paragraph")) return invalid (r,"kind");
      id = uid = g_uuid_string_random ();
      style = json_object_new ();
      json_object_set_string_member (style,"id",id);
      json_object_set_string_member (style,"kind",kind);
      json_array_add_object_element (list,style);
    }
  else
    {
      if (! id) return invalid (r,"styleId");
      for (; index < json_array_get_length (list); index++)
        {
          JsonObject *row = comp_object (list,index);
          if (row && str_eq (id,get_string (row,"id"))) { style = row; break; }
        }
      if (! style) return invalid (r,"styleId");
      kind = get_string (style,"kind");
    }
  if (create || rename) json_object_set_string_member (style,"name",name);
  if (create || update)
    {
      g_autoptr (JsonObject) info = snapshot_text (GIMP_TEXT_LAYER (source));
      copy_type (style,info,str_eq (kind,"paragraph"));
    }
  if (apply || update)
    {
      copy_type (props,style,str_eq (kind,"paragraph"));
      json_object_set_boolean_member (props,"clearMarkup",TRUE);
      for (GList *p = layers; p; p = p->next)
        if ((apply ? p->data == source : str_eq (id,parasite_string (p->data,NC_TYPE))) &&
            (! gimp_item_is_text_layer (p->data) || gimp_item_is_content_locked (p->data,NULL)))
          return fail (r,"TARGET_LOCKED","Unlock linked text before redefining its style","layerId");
    }
  gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Type Style");
  for (GList *p = layers; p; p = p->next)
    {
      gboolean linked = str_eq (id,parasite_string (p->data,NC_TYPE));
      if (remove && linked) gimp_item_parasite_detach (p->data,NC_TYPE,TRUE);
      if ((update && linked && p->data != source) || (apply && p->data == source))
        {
          gboolean ok;
          r->args = props;
          ok = change_text (r,p->data);
          r->args = args;
          if (! ok) { gimp_image_undo_group_end (image); return FALSE; }
          r->doc->revision--;
        }
    }
  if (source) attach_uid (GIMP_ITEM (source),NC_TYPE,id,TRUE);
  if (remove) json_array_remove_element (list,index);
  if (! apply) document_store (image,NC_TYPE,list,TRUE);
  gimp_image_undo_group_end (image);
  json_object_set_string_member (r->data,"styleId",id);
  r->doc->revision++;
  return TRUE;
}

/* Stage in bottom-to-top order and abort every preview on invalid input. */
static gboolean
apply_stack (Request *r)
{
  GimpLayer *layer = lookup_layer (r,"layerId");
  GimpImage *image = r->doc->image;
  JsonObject *args = r->args;
  JsonNode *node = json_object_get_member (args,"filters");
  const GimpParasite *shared_mask = NULL;
  JsonArray *list;
  g_autoptr (GPtrArray) pending = g_ptr_array_new_with_free_func (g_object_unref);
  if (! layer) return FALSE;
  if (! node || ! JSON_NODE_HOLDS_ARRAY (node)) return invalid (r,"filters");
  list = json_node_get_array (node);
  if (! json_array_get_length (list) || json_array_get_length (list) > 32) return invalid (r,"filters");
  if (! gimp_image_undo_is_enabled (image) || gimp_item_parasite_find (GIMP_ITEM (layer),ADJUSTMENT_PARASITE_NAME) ||
      (gimp_item_is_content_locked (GIMP_ITEM (layer),NULL) && ! gimp_item_parasite_find (GIMP_ITEM (layer),SMART_META)))
    return fail (r,"TARGET_LOCKED","Choose an editable layer or Smart Object","layerId");
  if (json_object_has_member (args,"maskFromLayer"))
    {
      GimpLayer *from = lookup_layer (r,"maskFromLayer");
      guint mw=0,mh=0;
      GimpItem *item=GIMP_ITEM (layer);
      if (! from) return FALSE;
      if (from==layer || GIMP_IS_GROUP_LAYER (layer) || ! nc_filter_mask (GIMP_ITEM (from),&mw,&mh) ||
          (gsize)gimp_item_get_width (item)*gimp_item_get_height (item)>MAX_BINARY-8)
        return invalid (r,"maskFromLayer");
      shared_mask=gimp_item_parasite_find (GIMP_ITEM (from),NC_FILTER_MASK);
      if (! shared_mask) return invalid (r,"maskFromLayer");
    }
  for (guint i = json_array_get_length (list); i > 0; i--)
    {
      JsonObject *entry = comp_object (list,i-1);
      GimpDrawableFilter *filter = NULL;
      gint mode = GIMP_LAYER_MODE_REPLACE;
      gboolean visible = TRUE;
      gdouble opacity = 1;
      if (! entry ||
          (json_object_has_member (entry,"opacity") && (! get_number (entry,"opacity",&opacity) || opacity < 0 || opacity > 1)) ||
          (json_object_has_member (entry,"visible") && ! get_bool (entry,"visible",&visible)) ||
          (json_object_has_member (entry,"blendMode") &&
           (! enum_by_nick (GIMP_TYPE_LAYER_MODE,get_string (entry,"blendMode"),&mode) ||
            (mode != GIMP_LAYER_MODE_REPLACE && ! (gimp_layer_mode_get_context (mode) & GIMP_LAYER_MODE_CONTEXT_FILTER)))))
        { invalid (r,"filters"); goto abort; }
      r->args = entry;
      if (! prepare_live_filter (r,GIMP_DRAWABLE (layer),&filter)) goto abort;
      g_ptr_array_add (pending,filter);
      gimp_drawable_filter_set_opacity (filter,opacity);
      gimp_drawable_filter_set_mode (filter,mode,GIMP_LAYER_COLOR_SPACE_AUTO,GIMP_LAYER_COLOR_SPACE_AUTO,GIMP_LAYER_COMPOSITE_AUTO);
      gimp_filter_set_active (GIMP_FILTER (filter),visible);
    }
  r->args = args;
  gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Apply Filter Stack");
  /* Previews are already attached, last prepared at row zero. Filter
   * undo remembers that row, so replay must restore row zero before one,
   * and so on. Commit top first without changing the compositing order. */
  for (guint i = pending->len; i > 0; i--)
    if (! gimp_next_filter_commit_live (g_ptr_array_index (pending,i-1)))
      {
        gimp_image_undo_group_end (image);
        for (guint j = i-1; j > 0; j--)
          gimp_next_filter_preview_abort (g_ptr_array_index (pending,j-1));
        if (i < pending->len) gimp_image_undo (image);
        return fail (r,"FAILED","Cannot commit stack","filters");
      }
  if (shared_mask)
    {
      g_autofree gchar *version=g_uuid_string_random ();
      gimp_item_parasite_attach (GIMP_ITEM (layer),shared_mask,TRUE);
      attach_uid (GIMP_ITEM (layer),NC_FILTER_MASK_VERSION,version,TRUE);
    }
  gimp_image_undo_group_end (image);
  gimp_drawable_update (GIMP_DRAWABLE (layer),0,0,-1,-1);
  r->doc->revision++;
  return TRUE;
abort:
  r->args = args;
  for (guint i = pending->len; i > 0; i--)
    gimp_next_filter_preview_abort (g_ptr_array_index (pending,i-1));
  return FALSE;
}
