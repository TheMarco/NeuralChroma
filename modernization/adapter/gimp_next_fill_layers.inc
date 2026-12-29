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

/* A linear gradient's direction is a normal. Apply the transpose of the
 * inverse placement for the angle shown in the editor, and the transpose
 * of the forward placement when the user actually changes that angle. */
static gdouble
fill_angle (gdouble angle, const GimpMatrix3 *m)
{
  gdouble x = cos (angle), y = sin (angle);
  return atan2 (x * m->coeff[0][1] + y * m->coeff[1][1],
                x * m->coeff[0][0] + y * m->coeff[1][0]);
}

static JsonObject *
snapshot_fill_source (GimpItem *item)
{
  JsonObject *config = snapshot_parasite_json (item, NC_FILL_META);
  GimpMatrix3 inverse;
  GimpInterpolationType sampling;
  gdouble angle;

  if (! config || ! json_object_has_member (config, "placement")) return config;
  read_source_placement (config, &inverse, &sampling);
  json_object_remove_member (config, "placement");
  if (str_eq (get_string (config, "kind"), "gradient") &&
      str_eq (get_string (config, "style"), "linear") && get_number (config, "angle", &angle))
    {
      gimp_matrix3_invert (&inverse);
      angle = fill_angle (angle * G_PI / 180, &inverse) * 180 / G_PI;
      json_object_set_double_member (config, "angle", round (angle * 1e9) / 1e9);
    }
  return config;
}

static gboolean
fill_tile_matches (GimpItem *item, FillSource *f)
{
  const GimpParasite *tile = gimp_item_parasite_find (item, NC_FILL_TILE);
  guint32 size;
  const guint8 *data = tile ? gimp_parasite_get_data (tile, &size) : NULL;

  if (! f->rgba) return ! tile;
  return data && size == f->tw * f->th * 4 && ! memcmp (f->rgba, data, size);
}

static void
render_fill_source (FillSource *f, GeglBuffer *buffer, gint w, gint h, const GimpMatrix3 *inverse)
{
  const Babl *format = babl_format ("R'G'B'A float");
  g_autofree gfloat *row = g_new (gfloat,w*4);
  /* Content-locked fills can be turned or scaled, but never trimmed.
   * Recover the recipe frame from the actual layer dimensions. Sample
   * analytically at pixel centres even after a very large downscale. */
  gdouble width = CLAMP (round (fabs (inverse->coeff[0][0]) * w + fabs (inverse->coeff[0][1]) * h),
                         1, GIMP_MAX_IMAGE_SIZE);
  gdouble height = CLAMP (round (fabs (inverse->coeff[1][0]) * w + fabs (inverse->coeff[1][1]) * h),
                          1, GIMP_MAX_IMAGE_SIZE);
  gdouble vx = cos (f->angle), vy = sin (f->angle);
  gdouble span = MAX (1,(width-1)*fabs (vx)+(height-1)*fabs (vy)) * f->scale;
  gdouble radius = MAX (1,hypot (width-1,height-1)) * f->scale / 2;
  gdouble cell = MAX (1,16*f->scale);
  gboolean stripes = str_eq (f->pattern,"stripes");
  gboolean dots = str_eq (f->pattern,"dots");

  for (gint j = 0; j < h; j++)
    {
      for (gint i = 0; i < w; i++)
        {
          gfloat *p = row+4*i;
          gdouble x, y;
          gimp_matrix3_transform_point (inverse, i + 0.5, j + 0.5, &x, &y);
          x = CLAMP (x - 0.5, 0, width - 1);
          y = CLAMP (y - 0.5, 0, height - 1);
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
      gegl_buffer_set (buffer,GEGL_RECTANGLE (0,j,w,1),0,format,row,GEGL_AUTO_ROWSTRIDE);
    }
}

/* Reuse the image's interpolation for rescaled patterns and gradients.
 * Paint the turned source before scaling so the scale operation sees the
 * exact same edge conditions and pixel centres as it does on raster layers.
 * Never allocate an unbounded intermediate based on an XCF parasite. */
static void
render_placed_fill (FillSource *f, GeglBuffer *target, gint w, gint h,
                    GimpMatrix3 *inverse, GimpInterpolationType sampling)
{
  const Babl *format = gegl_buffer_get_format (target);
  gdouble sw = round (w * (fabs (inverse->coeff[0][0]) + fabs (inverse->coeff[1][0])));
  gdouble sh = round (h * (fabs (inverse->coeff[0][1]) + fabs (inverse->coeff[1][1])));

  if ((sw != w || sh != h) && sw >= 1 && sh >= 1 &&
      sw <= GIMP_MAX_IMAGE_SIZE && sh <= GIMP_MAX_IMAGE_SIZE &&
      sw * sh * babl_format_get_bytes_per_pixel (format) <= 128 * 1024 * 1024)
    {
      GeglBuffer *source = gegl_buffer_new (GEGL_RECTANGLE (0, 0, (gint) sw, (gint) sh), format);
      GimpMatrix3 orientation;

      gimp_matrix3_identity (&orientation);
      gimp_matrix3_scale (&orientation, w / sw, h / sh);
      gimp_matrix3_mult (inverse, &orientation);
      for (gint i = 0; i < 2; i++)
        for (gint j = 0; j < 3; j++)
          orientation.coeff[i][j] = round (orientation.coeff[i][j]);
      render_fill_source (f, source, sw, sh, &orientation);
      gimp_gegl_apply_scale (source, NULL, NULL, target, sampling, w / sw, h / sh);
      g_object_unref (source);
    }
  else
    render_fill_source (f, target, w, h, inverse);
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
  GimpInterpolationType sampling = GIMP_INTERPOLATION_NONE;
  GimpMatrix3 inverse;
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
  if (! config || json_object_has_member (config, "placement") ||
      ! parse_fill_source (config,&f)) return invalid (r,"config");
  tile_bytes = f.rgba;
  gimp_matrix3_identity (&inverse);
  if (! create)
    {
      g_autoptr (JsonObject) current = snapshot_fill_source (item);
      g_autoptr (JsonObject) stored = snapshot_parasite_json (item, NC_FILL_META);
      JsonNode *placement = stored ? json_object_get_member (stored, "placement") : NULL;

      if (current && json_object_equal (current, config) && fill_tile_matches (item, &f))
        {
          set_id (r->data, "layerId", "layer", gimp_item_get_id (item));
          return TRUE;
        }
      if (placement)
        {
          gdouble visible, original, requested;

          read_source_placement (stored, &inverse, &sampling);
          if (f.gradient && ! f.radial)
            {
              /* Reuse the exact source angle on unrelated edits. */
              if (current && str_eq (get_string (current, "kind"), "gradient") &&
                  str_eq (get_string (current, "style"), "linear") &&
                  get_number (current, "angle", &visible) && get_number (config, "angle", &requested) &&
                  visible == requested && get_number (stored, "angle", &original))
                f.angle = original * G_PI / 180;
              else
                f.angle = fill_angle (f.angle, &inverse);
              json_object_set_double_member (config, "angle", f.angle * 180 / G_PI);
            }
          gimp_matrix3_invert (&inverse);
          json_object_set_member (config, "placement", json_node_copy (placement));
        }
    }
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
  render_placed_fill (&f, buffer, w, h, &inverse, sampling);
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
