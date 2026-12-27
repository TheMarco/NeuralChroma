/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "text/gimptext-path.h"
#include "path/gimppath-warp.h"

static gboolean
render_path_type (GimpLayer *layer, GimpPath *path, JsonObject *recipe, gboolean undo)
{
  GimpImage *image = gimp_item_get_image (GIMP_ITEM (layer));
  const gchar *family=get_string (recipe,"font"), *s=get_string (recipe,"content");
  const gchar *hex=get_string (recipe,"colorHex");
  GimpFont *font;
  GimpText *text;
  GimpPath *outline;
  GimpScanConvert *sc;
  gdouble size,spacing,shift;
  gboolean kern=TRUE,liga=TRUE;
  gint x,y,w=gimp_item_get_width (GIMP_ITEM (layer)),h=gimp_item_get_height (GIMP_ITEM (layer));
  g_autofree gchar *markup=NULL;
  g_autoptr (GeglBuffer) coverage=NULL;
  GeglColor *ink=NULL;
  g_autofree gfloat *row=NULL, *alpha=NULL;
  GeglBuffer *buffer=gimp_drawable_get_buffer (GIMP_DRAWABLE (layer));
  gfloat color[4];
  if (! family || ! s || ! *s || strlen (s)>4096 || ! valid_hex (hex) ||
      ! get_number (recipe,"fontSize",&size) || size < 1 || size > 2000 ||
      ! get_number (recipe,"letterSpacing",&spacing) || fabs (spacing)>500 ||
      ! get_number (recipe,"baseline",&shift) || fabs (shift)>5000 ||
      ! get_bool (recipe,"kerning",&kern) || ! get_bool (recipe,"ligatures",&liga)) return FALSE;
  font=GIMP_FONT (gimp_container_get_child_by_name (gimp_data_factory_get_container (image->gimp->font_factory),family));
  if (! font) font=gimp_context_get_font (gimp_get_user_context (image->gimp));
  if (! font) return FALSE;
  markup=g_markup_printf_escaped ("<markup><span font_features=\"kern=%d,liga=%d\">%s</span></markup>",kern,liga,s);
  text=g_object_new (GIMP_TYPE_TEXT,"gimp",image->gimp,"markup",markup,"font",font,"font-size",size,
                     "font-size-unit",gimp_unit_pixel (),"letter-spacing",spacing,NULL);
  outline=gimp_text_path_new (image,text);
  g_object_unref (text);
  if (! outline || ! gimp_path_stroke_get_next (outline,NULL)) { g_clear_object (&outline); return FALSE; }
  gimp_path_warp_path (path,outline,size+shift);
  gimp_item_get_offset (GIMP_ITEM (layer),&x,&y);
  coverage=gegl_buffer_new (GEGL_RECTANGLE (0,0,w,h),babl_format ("Y float"));
  sc=gimp_scan_convert_new ();
  gimp_scan_convert_add_bezier (sc,gimp_path_get_bezier (outline));
  gimp_scan_convert_render (sc,coverage,x,y,TRUE);
  gimp_scan_convert_free (sc);
  g_object_unref (outline);
  ink=gegl_color_new (hex);
  gegl_color_get_pixel (ink,babl_format ("R'G'B'A float"),color);
  g_object_unref (ink);
  if (undo) gimp_drawable_push_undo (GIMP_DRAWABLE (layer),"Edit Path Type",NULL,0,0,w,h);
  row=g_new (gfloat,4*w);
  alpha=g_new (gfloat,w);
  for (gint j=0;j<h;j++)
    {
      gegl_buffer_get (coverage,GEGL_RECTANGLE (0,j,w,1),1,babl_format ("Y float"),alpha,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
      for (gint i=0;i<w;i++) { memcpy (row+4*i,color,sizeof (color)); row[4*i+3]=alpha[i]; }
      gegl_buffer_set (buffer,GEGL_RECTANGLE (0,j,w,1),0,babl_format ("R'G'B'A float"),row,GEGL_AUTO_ROWSTRIDE);
    }
  gimp_drawable_update (GIMP_DRAWABLE (layer),0,0,w,h);
  return TRUE;
}

static gboolean
path_type (Request *r)
{
  GimpImage *image=r->doc->image;
  gboolean edit=json_object_has_member (r->args,"layerId");
  GimpLayer *layer=edit ? lookup_layer (r,"layerId") : NULL;
  gint id=parse_id (get_string (r->args,"pathId"),"path-");
  GimpItem *path=id ? gimp_item_get_by_id (image->gimp,id) : NULL;
  JsonNode *node=json_object_get_member (r->args,"config");
  JsonObject *config;
  if (edit && ! layer) return FALSE;
  if (edit && (! gimp_item_parasite_find (GIMP_ITEM (layer),NC_PATH_TYPE) || GIMP_IS_GROUP_LAYER (layer)))
    return invalid (r,"layerId");
  if (edit && str_eq (get_string (r->args,"action"),"rasterize"))
    {
      gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Rasterize Path Type");
      gimp_item_parasite_detach (GIMP_ITEM (layer),NC_PATH_TYPE,TRUE);
      gimp_item_parasite_detach (GIMP_ITEM (layer),NC_VECTOR,TRUE);
      gimp_item_set_lock_content (GIMP_ITEM (layer),FALSE,TRUE);
    }
  else
    {
      if (! GIMP_IS_PATH (path) || gimp_item_get_image (path)!=image || ! gimp_item_is_attached (path) ||
          ! gimp_path_stroke_get_next (GIMP_PATH (path),NULL)) return invalid (r,"pathId");
      if (! node || ! JSON_NODE_HOLDS_OBJECT (node)) return invalid (r,"config");
      config=json_node_get_object (node);
      if (! edit) layer=gimp_layer_new (image,gimp_image_get_width (image),gimp_image_get_height (image),
                                         gimp_image_get_layer_format (image,TRUE),"Type on Path",1,GIMP_LAYER_MODE_NORMAL);
      gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_LAYER_ADD,"Type on Path");
      if (! render_path_type (layer,GIMP_PATH (path),config,edit))
        {
          if (! edit) g_object_unref (layer);
          gimp_image_undo_group_end (image);
          return fail (r,"INVALID_ARGUMENT","Choose visible text, a font and valid spacing","config");
        }
      if (! edit) gimp_image_add_layer (image,layer,NULL,0,TRUE);
      link_path (GIMP_ITEM (layer),path);
      attach_parasite_json (GIMP_ITEM (layer),NC_PATH_TYPE,config,TRUE);
      gimp_item_set_lock_content (GIMP_ITEM (layer),TRUE,TRUE);
    }
  gimp_image_undo_group_end (image);
  set_id (r->data,"layerId","layer",gimp_item_get_id (GIMP_ITEM (layer)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
board_bounds (GimpLayer *layer, GeglRectangle *bounds)
{
  GimpLayerMask *mask = gimp_layer_get_mask (layer);
  gint ox, oy;

  if (!mask || !gimp_item_bounds (GIMP_ITEM (mask), &bounds->x, &bounds->y,
                                  &bounds->width, &bounds->height))
    return FALSE;
  gimp_item_get_offset (GIMP_ITEM (layer), &ox, &oy);
  bounds->x += ox;
  bounds->y += oy;
  return TRUE;
}

/* A new board's hard rectangular mask represents a frame. Once the user
 * paints a hole or feathers it, the mask is artwork and must be resampled. */
static gboolean
board_is_rectangle (GimpLayer *layer)
{
  GimpLayerMask *mask = gimp_layer_get_mask (layer);
  GeglRectangle b;
  GeglBufferIterator *iter;

  if (!mask || !gimp_item_bounds (GIMP_ITEM (mask), &b.x, &b.y, &b.width, &b.height))
    return FALSE;
  if (gimp_channel_is_full (GIMP_CHANNEL (mask))) return TRUE;
  iter = gegl_buffer_iterator_new (gimp_drawable_get_buffer (GIMP_DRAWABLE (mask)),
                                   &b, 0, babl_format ("Y float"),
                                   GEGL_ACCESS_READ, GEGL_ABYSS_NONE, 1);
  while (gegl_buffer_iterator_next (iter))
    {
      const gfloat *p = iter->items[0].data;
      for (gint i = 0; i < iter->length; i++)
        if (p[i] != 1.0f)
          {
            gegl_buffer_iterator_stop (iter);
            return FALSE;
          }
    }
  return TRUE;
}

static void
scale_with_boards (GimpImage *image, gint w, gint h, GimpInterpolationType interp)
{
  g_autoptr (GHashTable) frames = g_hash_table_new_full (g_direct_hash, g_direct_equal,
                                                        g_object_unref, g_free);
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  GHashTableIter iter;
  gpointer key, value;
  gboolean grouped;

  for (GList *p = layers; p; p = p->next)
    {
      GeglRectangle b;
      if (!gimp_item_parasite_find (GIMP_ITEM (p->data), NC_BOARD) ||
          !board_bounds (p->data, &b) || !board_is_rectangle (p->data))
        continue;
      nc_scale_rect (&b, gimp_image_get_width (image), gimp_image_get_height (image), w, h);
      g_hash_table_insert (frames, g_object_ref (p->data), g_memdup2 (&b, sizeof b));
    }
  grouped = g_hash_table_size (frames) &&
            gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_IMAGE_SCALE, NULL);
  gimp_image_scale (image, w, h, interp, NULL);
  g_hash_table_iter_init (&iter, frames);
  while (g_hash_table_iter_next (&iter, &key, &value))
    {
      GeglRectangle *b = value;
      GimpLayerMask *mask;
      gint ox, oy;
      if (!gimp_item_is_attached (GIMP_ITEM (key))) continue;
      mask = gimp_layer_get_mask (GIMP_LAYER (key));
      if (!mask) continue;
      gimp_item_get_offset (GIMP_ITEM (key), &ox, &oy);
      gimp_channel_select_rectangle (GIMP_CHANNEL (mask), b->x - ox, b->y - oy,
                                     b->width, b->height, GIMP_CHANNEL_OP_REPLACE,
                                     FALSE, 0, 0, TRUE);
    }
  if (grouped) gimp_image_undo_group_end (image);
}

/* A transparent backing layer keeps the frame in place when its contents
 * shrink. A group mask clips artwork outside the frame without cropping it. */
static gboolean
create_board (Request *r)
{
  GimpImage *image=r->doc->image;
  const gchar *name=get_string (r->args,"name");
  gint64 x,y,w,h;
  GimpLayer *group,*back,*target=NULL;
  GimpLayerMask *mask;
  GError *error=NULL;
  gint ox,oy;
  g_autoptr (JsonObject) frame=json_object_new ();
  if (! valid_name (name)) return invalid (r,"name");
  if (! get_int (r->args,"x",&x) || ! get_int (r->args,"y",&y) ||
      ! get_int (r->args,"width",&w) || ! get_int (r->args,"height",&h) ||
      x<0 || y<0 || w<1 || h<1 || x>gimp_image_get_width (image)-w ||
      y>gimp_image_get_height (image)-h) return invalid (r,"bounds");
  if (json_object_has_member (r->args,"layerId"))
    {
      target=lookup_layer (r,"layerId");
      if (! target) return FALSE;
      if (gimp_layer_get_parent (target) || gimp_item_parasite_find (GIMP_ITEM (target),NC_BOARD))
        return fail (r,"INVALID_TARGET","Select a top-level artwork layer","layerId");
    }
  group=gimp_group_layer_new (image);
  gimp_object_set_name (GIMP_OBJECT (group),name);
  back=gimp_layer_new (image,w,h,gimp_image_get_layer_format (image,TRUE),"Artboard bounds",1,GIMP_LAYER_MODE_NORMAL);
  gimp_item_set_offset (GIMP_ITEM (back),x,y);
  gegl_buffer_clear (gimp_drawable_get_buffer (GIMP_DRAWABLE (back)),NULL);
  gimp_item_set_lock_content (GIMP_ITEM (back),TRUE,FALSE);
  gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_LAYER_ADD,"New Artboard");
  gimp_image_add_layer (image,group,NULL,target?gimp_item_get_index (GIMP_ITEM (target)):0,TRUE);
  gimp_image_add_layer (image,back,group,0,TRUE);
  if (target) gimp_image_reorder_item (image,GIMP_ITEM (target),GIMP_ITEM (group),0,TRUE,"Add to Artboard");
  gimp_item_get_offset (GIMP_ITEM (group),&ox,&oy);
  mask=gimp_layer_create_mask (group,GIMP_ADD_MASK_BLACK,NULL);
  if (! mask || ! gimp_layer_add_mask (group,mask,FALSE,TRUE,&error))
    {
      gimp_image_undo_group_end (image);
      gimp_image_undo (image);
      return native_error (r,error,"layerId");
    }
  gimp_channel_select_rectangle (GIMP_CHANNEL (mask),x-ox,y-oy,w,h,GIMP_CHANNEL_OP_REPLACE,FALSE,0,0,TRUE);
  json_object_set_int_member (frame,"width",w);
  json_object_set_int_member (frame,"height",h);
  attach_parasite_json (GIMP_ITEM (group),NC_BOARD,frame,TRUE);
  gimp_image_undo_group_end (image);
  set_id (r->data,"layerId","layer",gimp_item_get_id (GIMP_ITEM (group)));
  r->doc->revision++;
  return TRUE;
}
