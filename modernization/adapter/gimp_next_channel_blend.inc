/* SPDX-License-Identifier: GPL-3.0-or-later
 * Apply Image and Calculations share canvas-space sampling. Delay writing
 * until every row has been sampled, including self-referential blends. */
typedef struct
{
  GeglBuffer *buffer;
  gint        x, y;
  gint        component; /* 0..3 = RGBA, 4 = gray, 5 = RGB, 6 = coverage */
  gboolean    invert;
} BlendInput;

static gboolean
blend_input (Request *r, const gchar *key, gboolean rgb, BlendInput *out,
             GimpNextMaskViews **views)
{
  JsonNode *node = json_object_get_member (r->args, key);
  JsonObject *obj = node && JSON_NODE_HOLDS_OBJECT (node) ? json_node_get_object (node) : NULL;
  const gchar *doc_id = obj ? get_string (obj, "document") : NULL;
  Document *doc = doc_id ? g_hash_table_lookup (r->worker->documents, doc_id) : r->doc;
  const gchar *channel, *layer_id;
  GimpImage *image;
  GimpChannel *alpha;
  gint64 inc, rev;

  if (! obj || ! doc) return invalid (r, key);
  if (doc_id && (! get_int (obj,"incarnation",&inc) || inc < 1 || (guint64) inc != doc->incarnation ||
                 ! get_int (obj,"revision",&rev) || rev < 0 || (guint64) rev != doc->revision))
    return fail (r,"STALE_REVISION","The source changed. Reopen the dialog.",key);
  if (doc != r->doc && (doc->interaction ||
      (doc->mode_preview_baselines && g_hash_table_size (doc->mode_preview_baselines))))
    return fail (r,"BUSY_INTERACTION","Finish editing the source first",key);
  image = doc->image;
  if (gimp_image_get_width (image) != gimp_image_get_width (r->doc->image) ||
      gimp_image_get_height (image) != gimp_image_get_height (r->doc->image))
    return fail (r,"INVALID_ARGUMENT","Source and destination must have the same canvas size", key);
  if (json_object_has_member (obj,"invert") && ! get_bool (obj,"invert",&out->invert))
    return invalid (r,key);
  channel = get_string (obj,"channel");
  layer_id = optional_string (obj,"layerId","merged");
  if (! channel) return invalid (r,key);
  alpha = find_alpha_channel (image,channel,TRUE);
  if (alpha)
    {
      out->component = 6;
      out->buffer = gimp_drawable_get_buffer (GIMP_DRAWABLE (alpha));
      return TRUE;
    }
  if (str_eq (channel,"red")) out->component = 0;
  else if (str_eq (channel,"green")) out->component = 1;
  else if (str_eq (channel,"blue")) out->component = 2;
  else if (str_eq (channel,"alpha")) out->component = 3;
  else if (str_eq (channel,"gray")) out->component = 4;
  else if (rgb && str_eq (channel,"rgb")) out->component = 5;
  else if (str_eq (channel,"mask")) out->component = 6;
  else return invalid (r,key);

  if (str_eq (layer_id,"merged"))
    {
      GimpPickable *projection = GIMP_PICKABLE (gimp_image_get_projection (image));
      if (out->component == 6) return invalid (r,key);
      *views = gimp_next_hide_inspected_masks (image);
      gimp_pickable_flush (projection);
      out->buffer = gimp_pickable_get_buffer (projection);
    }
  else
    {
      GimpLayer *layer = find_layer (image,layer_id);
      GimpDrawable *drawable;
      if (! layer || (out->component == 6 && ! gimp_layer_get_mask (layer)))
        return fail (r,"INVALID_TARGET","Source layer or mask is unavailable",key);
      drawable = out->component == 6 ? GIMP_DRAWABLE (gimp_layer_get_mask (layer)) : GIMP_DRAWABLE (layer);
      gimp_item_get_offset (GIMP_ITEM (drawable),&out->x,&out->y);
      out->buffer = gimp_drawable_get_buffer (drawable);
    }
  return TRUE;
}

static const Babl *
blend_mask_format (GeglBuffer *buffer)
{
  return gimp_babl_format_change_component_type (gegl_buffer_get_format (buffer), GIMP_COMPONENT_TYPE_FLOAT);
}

static void
blend_read (BlendInput *src, gint x, gint y, gint w, gfloat *row)
{
  gboolean mask = src->component == 6;
  const Babl *fmt = mask ? blend_mask_format (src->buffer) : babl_format ("R'G'B'A float");

  retouch_row (src->buffer,fmt,x-src->x,y-src->y,w,row);
  for (gint i = w-1; i >= 0; i--)
    {
      gfloat *p = row + i*4;
      if (src->component != 5)
        {
          gfloat v = mask ? row[i] : src->component == 4 ?
                     0.2126f*p[0] + 0.7152f*p[1] + 0.0722f*p[2] : p[src->component];
          p[0] = p[1] = p[2] = v;
          if (mask || src->component == 3) p[3] = 1;
        }
      if (src->invert)
        for (gint c = 0; c < 3; c++) p[c] = 1-p[c];
    }
}

static gfloat
blend_channel (gint mode, gfloat a, gfloat b, gdouble scale, gdouble offset)
{
  switch (mode)
    {
    case 1: return a*b;
    case 2: return a+b-a*b;
    case 3: return a <= 0.5f ? 2*a*b : 1-2*(1-a)*(1-b);
    case 4: return MIN (a,b);
    case 5: return MAX (a,b);
    case 6: return fabsf (a-b);
    case 7: return a+b-2*a*b;
    case 8:
      if (b < 0.5f) return a-(1-2*b)*a*(1-a);
      return a+(2*b-1)*((a <= 0.25f ? ((16*a-12)*a+4)*a : sqrtf (a))-a);
    case 9: return b <= 0.5f ? 2*a*b : 1-2*(1-a)*(1-b);
    case 10: return CLAMP ((a+b)/scale+offset/255,0,1);
    case 11: return CLAMP ((a-b)/scale+offset/255,0,1);
    default: return b;
    }
}

static gboolean
channel_blend_command (Request *r)
{
  static const gchar *modes[] = { "normal","multiply","screen","overlay","darken","lighten",
                                  "difference","exclusion","soft-light","hard-light","add","subtract" };
  GimpImage *image = r->doc->image;
  gboolean calc = str_eq (r->command,"image.calculations");
  const gchar *label = calc ? "Calculations" : "Apply Image";
  const gchar *blend = optional_string (r->args,"blend","multiply");
  const gchar *target = get_string (r->args,"target");
  const gchar *name = get_string (r->args,"name");
  gboolean create = calc && str_eq (target,"new");
  gboolean color = ! calc && str_eq (target,"layer");
  gboolean preserve = TRUE;
  BlendInput first = {0}, second = {0};
  g_autoptr (GimpNextMaskViews) first_views = NULL;
  g_autoptr (GimpNextMaskViews) second_views = NULL;
  gint width = gimp_image_get_width (image), height = gimp_image_get_height (image);
  gint ox = 0, oy = 0;
  GeglRectangle area = {0,0,width,height};
  GimpDrawable *dest = NULL;
  GimpChannel *sel = gimp_image_get_mask (image);
  GeglBuffer *selection = NULL;
  g_autoptr (GeglBuffer) result = NULL;
  g_autofree gfloat *a = NULL, *b = NULL, *coverage = NULL;
  const Babl *format;
  gdouble opacity = 1, scale = 1, offset = 0;
  guint mode;
  gint w;

  for (mode = 0; mode < G_N_ELEMENTS (modes); mode++)
    if (str_eq (blend,modes[mode])) break;
  if (mode == G_N_ELEMENTS (modes)) return invalid (r,"blend");
  if (json_object_has_member (r->args,"opacity") &&
      (! get_number (r->args,"opacity",&opacity) || opacity < 0 || opacity > 1))
    return invalid (r,"opacity");
  if (json_object_has_member (r->args,"scale") &&
      (! get_number (r->args,"scale",&scale) || scale < 1 || scale > 2)) return invalid (r,"scale");
  if (json_object_has_member (r->args,"offset") &&
      (! get_number (r->args,"offset",&offset) || offset < -255 || offset > 255)) return invalid (r,"offset");
  if (json_object_has_member (r->args,"preserveTransparency") &&
      ! get_bool (r->args,"preserveTransparency",&preserve)) return invalid (r,"preserveTransparency");
  if (! blend_input (r,"source",!calc,&first,&first_views)) return FALSE;
  if (calc)
    {
      if (! blend_input (r,"second",FALSE,&second,&second_views)) return FALSE;
      if (create)
        {
          if (! valid_name (name) || str_eq (name,GIMP_IMAGE_QUICK_MASK_NAME) ||
              gimp_image_get_channel_by_name (image,name))
            return fail (r,"INVALID_ARGUMENT","Choose a unique channel name","name");
        }
      else if (str_eq (target,"selection")) dest = GIMP_DRAWABLE (sel);
      else return invalid (r,"target");
    }
  else
    {
      if (color || str_eq (target,"mask"))
        {
          GimpLayer *layer = find_layer (image,get_string (r->args,"layerId"));
          GeglRectangle bounds;
          if (! layer || (! color && ! gimp_layer_get_mask (layer)) ||
              (color && (gimp_image_get_base_type (image) == GIMP_INDEXED ||
                         GIMP_IS_GROUP_LAYER (layer) || has_live_source (layer) ||
                         gimp_item_parasite_find (GIMP_ITEM (layer),ADJUSTMENT_PARASITE_NAME) ||
                         gimp_item_parasite_find (GIMP_ITEM (layer),SHAPE_PARASITE_NAME))))
            return fail (r,"INVALID_TARGET","Choose a pixel layer or an existing mask","layerId");
          dest = color ? GIMP_DRAWABLE (layer) : GIMP_DRAWABLE (gimp_layer_get_mask (layer));
          if (color && gimp_layer_is_alpha_locked (layer,NULL)) preserve = TRUE;
          gimp_item_get_offset (GIMP_ITEM (dest),&ox,&oy);
          bounds = (GeglRectangle){ox,oy,gimp_item_get_width (GIMP_ITEM (dest)),gimp_item_get_height (GIMP_ITEM (dest))};
          if (! gegl_rectangle_intersect (&area,&area,&bounds))
            return fail (r,"INVALID_ARGUMENT","Layer is outside the canvas","layerId");
        }
      else
        {
          GimpChannel *channel = target ? find_alpha_channel (image,target,FALSE) : NULL;
          if (! channel) return invalid (r,"target");
          dest = GIMP_DRAWABLE (channel);
        }
      if (gimp_next_target_locked (GIMP_ITEM (dest)))
        return fail (r,"LOCKED","Unlock the destination first","target");
      if (! gimp_channel_is_empty (sel))
        {
          GeglRectangle bounds;
          selection = gimp_drawable_get_buffer (GIMP_DRAWABLE (sel));
          if (! gimp_item_bounds (GIMP_ITEM (sel),&bounds.x,&bounds.y,&bounds.width,&bounds.height) ||
              ! gegl_rectangle_intersect (&area,&area,&bounds))
            return fail (r,"INVALID_ARGUMENT","Selection misses the destination","target");
        }
      second = first;
      first = (BlendInput){gimp_drawable_get_buffer (dest),ox,oy,color ? 5 : 6,FALSE};
    }
  w = area.width;
  format = color ? babl_format ("R'G'B'A float") : babl_format ("Y float");
  result = create ? gegl_buffer_new (&area,gimp_image_get_mask_format (image)) :
                    gegl_buffer_dup (gimp_drawable_get_buffer (dest));
  if (! color) format = blend_mask_format (result);
  a = g_new (gfloat,4*w);
  b = g_new (gfloat,4*w);
  coverage = g_new (gfloat,w);
  for (gint j = 0; j < area.height; j++)
    {
      gint y = area.y + j;
      blend_read (&first,area.x,y,w,a);
      blend_read (&second,area.x,y,w,b);
      if (selection) retouch_row (selection,blend_mask_format (selection),area.x,y,w,coverage);
      for (gint i = 0; i < w; i++)
        {
          gfloat *base = a+4*i, *src = b+4*i;
          gfloat weight = opacity * (selection ? coverage[i] : 1) * (calc ? 1 : src[3]);
          if (color)
            {
              gfloat alpha = preserve ? base[3] : base[3]+weight*(1-base[3]);
              if (alpha <= 0 || weight <= 0) continue;
              for (gint c = 0; c < 3; c++)
                {
                  gfloat v = blend_channel (mode,base[c],src[c],scale,offset);
                  if (! preserve) v = base[3]*v+(1-base[3])*src[c];
                  base[c] += (v-base[c])*(preserve ? weight : weight/alpha);
                }
              base[3] = alpha;
            }
          else
            {
              gfloat v = 0.2126f*src[0]+0.7152f*src[1]+0.0722f*src[2];
              a[i] = base[0] + weight*(blend_channel (mode,base[0],v,scale,offset)-base[0]);
            }
        }
      gegl_buffer_set (result,GEGL_RECTANGLE (area.x-ox,y-oy,w,1),0,format,a,GEGL_AUTO_ROWSTRIDE);
    }
  if (create)
    {
      GimpChannel *channel = gimp_channel_new (image,width,height,name,NULL);
      /* Saved channels may use Y' while the selection uses Y. These are
       * coverage samples, so never apply a color transfer curve here. */
      gimp_channel_combine_buffer (channel,result,GIMP_CHANNEL_OP_REPLACE,0,0);
      gimp_item_set_visible (GIMP_ITEM (channel),FALSE,FALSE);
      if (! gimp_image_add_channel (image,channel,NULL,0,TRUE))
        {
          g_object_unref (channel);
          return fail (r,"FAILED","Could not create channel","target");
        }
      gimp_image_unset_selected_channels (image);
      set_id (r->data,"channelId","channel",gimp_item_get_id (GIMP_ITEM (channel)));
    }
  else if (calc)
    gimp_channel_select_buffer (sel,label,result,0,0,GIMP_CHANNEL_OP_REPLACE,FALSE,0,0);
  else
    {
      area.x -= ox;
      area.y -= oy;
      retouch_commit (dest,result,&area,label);
    }
  r->doc->revision++;
  return TRUE;
}
