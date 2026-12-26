/* SPDX-License-Identifier: GPL-3.0-or-later
 * The rendered layer remains usable in other XCF readers. Its editable
 * recipe and optional tile are independent of the mask and live filters. */
#define NC_FILL_TILE "nc-fill-rgba-v1"

typedef struct
{
  gdouble pos;
  gfloat  color[3];
} FillStop;

typedef struct
{
  gboolean solid, gradient, radial;
  gdouble angle, scale;
  const gchar *pattern;
  FillStop stops[32];
  guint n;
  gint tw,th;
  guint8 *rgba;
} FillSource;

static gboolean
fill_color (const gchar *hex, gfloat *out)
{
  guchar r,g,b;
  if (! parse_hex_rgb_u8 (hex,&r,&g,&b)) return FALSE;
  out[0] = r/255.f;
  out[1] = g/255.f;
  out[2] = b/255.f;
  return TRUE;
}

static gboolean
parse_fill_source (JsonObject *config, FillSource *f)
{
  const gchar *kind = get_string (config,"kind");
  const gchar *style = get_string (config,"style");
  JsonNode *node = json_object_get_member (config,"stops");
  f->solid = str_eq (kind,"solid");
  f->gradient = str_eq (kind,"gradient");
  f->radial = str_eq (style,"radial");
  f->pattern = get_string (config,"pattern");
  f->n = 2;
  f->stops[1].pos = 1;
  if ((! f->solid && ! f->gradient && ! str_eq (kind,"pattern")) ||
      ! fill_color (get_string (config,"color"),f->stops[0].color) ||
      ! fill_color (get_string (config,"color2"),f->stops[1].color) ||
      ! get_number (config,"scale",&f->scale) || f->scale < 1 || f->scale > 1000 ||
      ! get_number (config,"angle",&f->angle) || fabs (f->angle) > 180 ||
      (! f->radial && ! str_eq (style,"linear")) ||
      (! str_eq (f->pattern,"image") && ! str_eq (f->pattern,"checker") &&
       ! str_eq (f->pattern,"stripes") && ! str_eq (f->pattern,"dots")))
    return FALSE;
  f->scale /= 100;
  f->angle *= G_PI / 180;
  if (node)
    {
      JsonArray *stops;
      if (! f->gradient || ! JSON_NODE_HOLDS_ARRAY (node)) return FALSE;
      stops = json_node_get_array (node);
      f->n = json_array_get_length (stops);
      if (f->n < 2 || f->n > G_N_ELEMENTS (f->stops)) return FALSE;
      for (guint i = 0; i < f->n; i++)
        {
          JsonObject *s = comp_object (stops,i);
          if (! s || ! get_number (s,"position",&f->stops[i].pos) ||
              f->stops[i].pos < 0 || f->stops[i].pos > 1 ||
              (i && f->stops[i].pos < f->stops[i-1].pos) ||
              ! fill_color (get_string (s,"hex"),f->stops[i].color)) return FALSE;
        }
    }
  if (! f->solid && ! f->gradient && str_eq (f->pattern,"image"))
    {
      JsonNode *tile_node = json_object_get_member (config,"tile");
      JsonObject *tile;
      gint64 w,h;
      const gchar *bytes;
      gsize len;
      if (! tile_node || ! JSON_NODE_HOLDS_OBJECT (tile_node)) return FALSE;
      tile = json_node_get_object (tile_node);
      bytes = get_string (tile,"rgba");
      if (! get_int (tile,"width",&w) || ! get_int (tile,"height",&h) ||
          w < 1 || h < 1 || w > 512 || h > 512 || ! bytes ||
          strlen (bytes) != ((w*h*4+2)/3)*4) return FALSE;
      f->tw = w;
      f->th = h;
      f->rgba = g_base64_decode (bytes,&len);
      if (! f->rgba || len != w*h*4)
        { g_clear_pointer (&f->rgba,g_free); return FALSE; }
      /* Keep binary data out of snapshots, including incremental edits. */
      json_object_remove_member (tile,"rgba");
    }
  else if (json_object_has_member (config,"tile")) return FALSE;
  return TRUE;
}

static void
render_fill_source (FillSource *f, GeglBuffer *buffer, gint width, gint height)
{
  const Babl *format = babl_format ("R'G'B'A float");
  g_autofree gfloat *row = g_new (gfloat,width*4);
  gdouble vx = cos (f->angle), vy = sin (f->angle);
  gdouble span = MAX (1,(width-1)*fabs (vx)+(height-1)*fabs (vy)) * f->scale;
  gdouble radius = MAX (1,hypot (width-1,height-1)) * f->scale / 2;
  gdouble cell = MAX (1,16*f->scale);
  gboolean stripes = str_eq (f->pattern,"stripes");
  gboolean dots = str_eq (f->pattern,"dots");

  for (gint y = 0; y < height; y++)
    {
      for (gint x = 0; x < width; x++)
        {
          gfloat *p = row+4*x;
          p[3] = 1;
          if (f->gradient)
            {
              gdouble dx = x-(width-1)*0.5, dy = y-(height-1)*0.5;
              gdouble t = f->radial ? hypot (dx,dy)/radius : 0.5 + (dx*vx+dy*vy)/span;
              guint i = 0;
              while (i+1 < f->n && f->stops[i+1].pos <= t) i++;
              if (i+1 == f->n || t <= f->stops[i].pos)
                memcpy (p,f->stops[i].color,3*sizeof (gfloat));
              else
                {
                  gdouble k = (t-f->stops[i].pos)/(f->stops[i+1].pos-f->stops[i].pos);
                  for (gint c = 0; c < 3; c++)
                    p[c] = (1-k)*f->stops[i].color[c] + k*f->stops[i+1].color[c];
                }
            }
          else if (f->rgba)
            {
              gint tx = ((gint) floor (x/f->scale)) % f->tw;
              gint ty = ((gint) floor (y/f->scale)) % f->th;
              const guint8 *pixel = f->rgba+4*(ty*f->tw+tx);
              for (gint c = 0; c < 4; c++) p[c] = pixel[c]/255.f;
            }
          else
            {
              gboolean alt = FALSE;
              if (! f->solid)
                {
                  if (stripes) alt = ((gint) floor ((x+y)/(G_SQRT2*cell))) % 2;
                  else if (dots) alt = hypot (fmod (x+0.5,cell)-cell/2,fmod (y+0.5,cell)-cell/2) > cell/4;
                  else alt = (((gint) (x/cell))+((gint) (y/cell))) % 2;
                }
              memcpy (p,f->stops[alt ? 1 : 0].color,3*sizeof (gfloat));
            }
        }
      gegl_buffer_set (buffer,GEGL_RECTANGLE (0,y,width,1),0,format,row,GEGL_AUTO_ROWSTRIDE);
    }
}

static gboolean
fill_tile_command (Request *r)
{
  GimpLayer *layer = find_layer (r->doc->image,get_string (r->args,"layerId"));
  const GimpParasite *tile = layer ? gimp_item_parasite_find (GIMP_ITEM (layer),NC_FILL_TILE) : NULL;
  guint32 size;
  const guint8 *bytes = tile ? gimp_parasite_get_data (tile,&size) : NULL;
  g_autofree gchar *encoded = NULL;
  if (! bytes || ! size || size > 512*512*4) return invalid (r,"layerId");
  encoded = g_base64_encode (bytes,size);
  json_object_set_string_member (r->data,"rgba",encoded);
  return TRUE;
}

static gboolean
fill_source_command (Request *r)
{
  GimpImage *image = r->doc->image;
  const gchar *action = get_string (r->args,"action");
  const gchar *name = get_string (r->args,"name");
  const gchar *id = get_string (r->args,"layerId");
  GimpLayer *layer = id ? find_layer (image,id) : NULL;
  GimpLayer *parent = layer ? gimp_layer_get_parent (layer) : NULL;
  GimpItem *item = GIMP_ITEM (layer);
  gboolean create = str_eq (action,"create");
  gboolean rasterize = str_eq (action,"rasterize");
  gboolean selection = FALSE;
  gint w,h,index = layer ? gimp_item_get_index (item) : 0;
  JsonNode *node = json_object_get_member (r->args,"config");
  JsonObject *config = node && JSON_NODE_HOLDS_OBJECT (node) ? json_node_get_object (node) : NULL;
  FillSource f = {0};
  g_autofree guint8 *tile_bytes = NULL;
  GeglBuffer *buffer;
  const gchar *label = create ? "New Fill Layer" : rasterize ? "Rasterize Fill Layer" : "Edit Fill Layer";

  if (! create && ! rasterize && ! str_eq (action,"edit")) return invalid (r,"action");
  if ((id && ! layer) || (! create && (! layer || ! gimp_item_parasite_find (item,NC_FILL_META) ||
      GIMP_IS_GROUP_LAYER (layer) || GIMP_IS_RASTERIZABLE (layer))))
    return fail (r,"INVALID_TARGET","Select an editable fill layer","layerId");
  if (create && ! id && (json_object_has_member (r->args,"parentId") ||
                         json_object_has_member (r->args,"position")) &&
      ! layer_destination (r,NULL,&parent,&index)) return FALSE;
  /* Group content checks include unrelated locked children such as the
   * artboard backing. Only a lock on the destination ancestry blocks a fill. */
  for (GimpLayer *p = parent; p; p = gimp_layer_get_parent (p))
    if (gimp_item_get_lock_content (GIMP_ITEM (p)))
      return fail (r,"LOCKED","Unlock the parent group first","layerId");
  if (rasterize)
    {
      gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,label);
      gimp_item_parasite_detach (item,NC_FILL_META,TRUE);
      if (gimp_item_parasite_find (item,NC_FILL_TILE)) gimp_item_parasite_detach (item,NC_FILL_TILE,TRUE);
      gimp_item_set_lock_content (item,FALSE,TRUE);
      gimp_image_undo_group_end (image);
      set_id (r->data,"layerId","layer",gimp_item_get_id (item));
      r->doc->revision++;
      return TRUE;
    }
  if (gimp_image_get_base_type (image) == GIMP_INDEXED)
    return fail (r,"INVALID_TARGET","Convert to RGB or grayscale first","layerId");
  if (create && name && ! valid_name (name)) return invalid (r,"name");
  if (json_object_has_member (r->args,"useSelection") &&
      (! get_bool (r->args,"useSelection",&selection) ||
       (selection && (! create || gimp_channel_is_empty (gimp_image_get_mask (image))))))
    return invalid (r,"useSelection");
  if (! config || ! parse_fill_source (config,&f)) return invalid (r,"config");
  tile_bytes = f.rgba;
  w = create ? gimp_image_get_width (image) : gimp_item_get_width (item);
  h = create ? gimp_image_get_height (image) : gimp_item_get_height (item);
  if (create)
    {
      if (! name) name = f.solid ? "Solid Color" : f.gradient ? "Gradient Fill" : "Pattern Fill";
      layer = gimp_layer_new (image,w,h,gimp_image_get_layer_format (image,TRUE),name,1,GIMP_LAYER_MODE_NORMAL);
      item = GIMP_ITEM (layer);
    }
  buffer = gimp_drawable_get_buffer (GIMP_DRAWABLE (layer));
  gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_LAYER_ADD,label);
  if (create && ! gimp_image_add_layer (image,layer,parent,index,TRUE))
    {
      gimp_image_undo_group_end (image);
      g_object_unref (layer);
      return fail (r,"FAILED","Could not add fill layer","layerId");
    }
  if (! create) gimp_drawable_push_undo (GIMP_DRAWABLE (layer),label,NULL,0,0,w,h);
  render_fill_source (&f,buffer,w,h);
  attach_parasite_json (item,NC_FILL_META,config,TRUE);
  if (tile_bytes)
    {
      GimpParasite *p = gimp_parasite_new (NC_FILL_TILE,GIMP_PARASITE_PERSISTENT|GIMP_PARASITE_UNDOABLE,
                                           f.tw*f.th*4,tile_bytes);
      gimp_item_parasite_attach (item,p,TRUE);
      gimp_parasite_free (p);
    }
  else if (gimp_item_parasite_find (item,NC_FILL_TILE)) gimp_item_parasite_detach (item,NC_FILL_TILE,TRUE);
  if (selection)
    {
      GimpLayerMask *mask = gimp_layer_create_mask (layer,GIMP_ADD_MASK_SELECTION,NULL);
      gimp_layer_add_mask (layer,mask,FALSE,TRUE,NULL);
    }
  gimp_item_set_lock_content (item,TRUE,TRUE);
  gimp_drawable_update (GIMP_DRAWABLE (layer),0,0,w,h);
  gimp_image_undo_group_end (image);
  set_id (r->data,"layerId","layer",gimp_item_get_id (item));
  r->doc->revision++;
  return TRUE;
}
