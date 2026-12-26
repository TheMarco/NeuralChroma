/* SPDX-License-Identifier: GPL-3.0-or-later
 * Process plates remain independent native paintable XCF channels. */
static gboolean
print_plates (Request *r)
{
  GimpImage *image=r->doc->image;
  const gchar *mode=get_string (r->args,"mode"), *set=get_string (r->args,"setId");
  gboolean cmyk=str_eq (mode,"cmyk"),lab=str_eq (mode,"lab"),rgb=str_eq (mode,"rgb");
  const gchar *names[]={"Cyan","Magenta","Yellow","Black","Alpha"};
  const gchar *other[]={"Lightness","a","b","Alpha"};
  const gchar *red[]={"Red","Green","Blue","Alpha"};
  gint n=cmyk?5:4,w=gimp_image_get_width (image),h=gimp_image_get_height (image);
  GimpChannel *channels[5]={NULL};
  GeglBuffer *plates[5],*buffer;
  const Babl *formats[5], *process=NULL;
  GimpColorProfile *profile=gimp_image_get_simulation_profile (image);
  g_autofree gchar *uid=NULL;
  g_autofree gfloat *row=NULL,*values=NULL;
  GimpLayer *result=NULL;
  GimpContainer *all=gimp_image_get_channels (image);
  const gchar *profile_label=NULL;
  gint64 ink_limit=0;
  gboolean overprint=FALSE;
  struct { GeglBuffer *buffer; const Babl *format; gfloat rgb[3]; gfloat opacity; } spots[32];
  guint spot_count=0;
  g_autofree gfloat *coverage=NULL;
  if (json_object_has_member (r->args,"inkLimit") &&
      (! set || ! cmyk || ! get_int (r->args,"inkLimit",&ink_limit) || ink_limit<100 || ink_limit>400))
    return invalid (r,"inkLimit");
  if (json_object_has_member (r->args,"overprint") &&
      (! set || ink_limit || ! get_bool (r->args,"overprint",&overprint)))
    return invalid (r,"overprint");
  if (gimp_image_get_base_type (image)!=GIMP_RGB) return fail (r,"INVALID_TARGET","Convert the document to RGB first","mode");
  if (str_eq (mode,"spot"))
    {
      const gchar *hex=get_string (r->args,"colorHex"),*name=get_string (r->args,"name");
      GimpChannel *selection=gimp_image_get_mask (image),*spot;
      GeglColor *color;
      gint64 solidity = 100;
      g_autoptr (JsonObject) meta=json_object_new ();
      if (json_object_has_member (r->args,"solidity") &&
          (! get_int (r->args,"solidity",&solidity) || solidity<0 || solidity>100))
        return invalid (r,"solidity");
      if (! valid_hex (hex) || ! valid_name (name)) return invalid (r,"name");
      spot=copy_alpha_channel (image,selection,name);
      color=gegl_color_new (hex);
      gimp_channel_set_color (spot,color,FALSE);
      g_object_unref (color);
      gimp_channel_set_show_masked (spot,FALSE);
      gimp_item_set_visible (GIMP_ITEM (spot),FALSE,FALSE);
      json_object_set_string_member (meta,"mode","spot");
      json_object_set_string_member (meta,"colorHex",hex);
      json_object_set_int_member (meta,"solidity",solidity);
      attach_parasite_json (GIMP_ITEM (spot),NC_PLATE,meta,FALSE);
      if (! gimp_image_add_channel (image,spot,NULL,0,TRUE))
        { g_object_unref (spot); return invalid (r,"name"); }
      gimp_image_unset_selected_channels (image);
      set_id (r->data,"channelId","channel",gimp_item_get_id (GIMP_ITEM (spot)));
      r->doc->revision++;
      return TRUE;
    }
  if (! lab && ! cmyk && ! rgb) return invalid (r,"mode");
  if (cmyk && profile && gimp_color_profile_is_cmyk (profile))
    {
      const Babl *space=gimp_color_profile_get_space (profile,GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC,NULL);
      if (! space) return invalid (r,"profile");
      process=babl_format_with_space ("CMYK float",space);
      profile_label=gimp_color_profile_get_label (profile);
    }
  if (lab) process=babl_format ("CIE Lab float");
  if (set)
    {
      for (gint i=0;i<gimp_container_get_n_children (all);i++)
        {
          GimpItem *item=GIMP_ITEM (gimp_container_get_child_by_index (all,i));
          g_autoptr (JsonObject) meta=snapshot_parasite_json (item,NC_PLATE);
          gint64 k;
          if (overprint && meta && str_eq (get_string (meta,"mode"),"spot"))
            {
              const gchar *hex=get_string (meta,"colorHex");
              gint64 solidity=100;
              GeglColor *color=NULL;
              if (spot_count>=G_N_ELEMENTS (spots) || ! valid_hex (hex))
                return invalid (r,"overprint");
              color=gegl_color_new (hex);
              gegl_color_get_pixel (color,babl_format ("R'G'B' float"),spots[spot_count].rgb);
              g_object_unref (color);
              get_int (meta,"solidity",&solidity);
              spots[spot_count].buffer=gimp_drawable_get_buffer (GIMP_DRAWABLE (item));
              spots[spot_count].format=gimp_babl_format_change_component_type (
                gegl_buffer_get_format (spots[spot_count].buffer),GIMP_COMPONENT_TYPE_FLOAT);
              spots[spot_count].opacity=CLAMP (solidity,0,100)/100.f;
              spot_count++;
              continue;
            }
          if (! meta || ! str_eq (set,get_string (meta,"setId")) || ! str_eq (mode,get_string (meta,"mode"))) continue;
          if (! get_int (meta,"index",&k) || k<0 || k>=n || channels[k]) return invalid (r,"setId");
          if (g_strcmp0 (profile_label,get_string (meta,"profile")))
            return fail (r,"INVALID_ARGUMENT","Restore the original CMYK proof profile first","setId");
          channels[k]=GIMP_CHANNEL (item);
        }
      for (gint k=0;k<n;k++) if (! channels[k]) return fail (r,"INVALID_TARGET","Incomplete plate set","setId");
      if (overprint && ! spot_count) return invalid (r,"overprint");
      if (overprint) coverage=g_new (gfloat,w);
      result=gimp_layer_new (image,w,h,gimp_image_get_layer_format (image,TRUE),
                             ink_limit?"Total ink warning":overprint?"Spot overprint proof":lab?"Lab composite":cmyk?"CMYK composite":"RGB composite",1,GIMP_LAYER_MODE_NORMAL);
      buffer=gimp_drawable_get_buffer (GIMP_DRAWABLE (result));
    }
  else
    {
      uid=g_uuid_string_random ();
      gimp_pickable_flush (GIMP_PICKABLE (image));
      buffer=gimp_pickable_get_buffer (GIMP_PICKABLE (image));
      for (gint k=0;k<n;k++)
        {
          g_autoptr (JsonObject) meta=json_object_new ();
          g_autofree gchar *name=g_strdup_printf ("%s · %s",lab?"Lab":cmyk?"CMYK":"RGB",lab?other[k]:cmyk?names[k]:red[k]);
          channels[k]=gimp_channel_new (image,w,h,name,NULL);
          gimp_item_set_visible (GIMP_ITEM (channels[k]),FALSE,FALSE);
          json_object_set_string_member (meta,"mode",mode);
          json_object_set_string_member (meta,"setId",uid);
          if (profile_label) json_object_set_string_member (meta,"profile",profile_label);
          json_object_set_int_member (meta,"index",k);
          attach_parasite_json (GIMP_ITEM (channels[k]),NC_PLATE,meta,FALSE);
        }
    }
  for (gint k=0;k<n;k++)
    {
      plates[k]=gimp_drawable_get_buffer (GIMP_DRAWABLE (channels[k]));
      formats[k]=gimp_babl_format_change_component_type (gegl_buffer_get_format (plates[k]),GIMP_COMPONENT_TYPE_FLOAT);
    }
  row=g_new (gfloat,4*w);
  values=g_new (gfloat,n*w);
  for (gint y=0;y<h;y++)
    {
      GeglRectangle line={0,y,w,1};
      if (! set)
        {
          gegl_buffer_get (buffer,&line,1,babl_format ("R'G'B'A float"),row,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
          for (gint x=0;x<w;x++) values[(n-1)*w+x]=row[x*4+3];
          if (process) gegl_buffer_get (buffer,&line,1,process,row,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
          for (gint x=0;x<w;x++)
            {
              gfloat *p=row+x*(lab?3:4);
              if (cmyk && ! process)
                {
                  gfloat max=MAX (p[0],MAX (p[1],p[2]));
                  for (gint c=0;c<3;c++)values[c*w+x]=max>0?1-p[c]/max:0;
                  values[3*w+x]=1-max;
                }
              else for (gint c=0;c<n-1;c++)
                values[c*w+x]=lab?(c?(p[c]+128)/255:p[c]/100):p[c];
            }
          for (gint k=0;k<n;k++) gegl_buffer_set (plates[k],&line,0,formats[k],values+k*w,GEGL_AUTO_ROWSTRIDE);
        }
      else
        {
          for (gint k=0;k<n;k++) gegl_buffer_get (plates[k],&line,1,formats[k],values+k*w,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
          for (gint x=0;x<w;x++)
            for (gint c=0;c<n-1;c++)
              {
                gfloat v=values[c*w+x];
                row[x*(lab?3:4)+c]=lab?(c?v*255-128:v*100):cmyk&&!process?(1-v)*(1-values[3*w+x]):v;
              }
          if (process)
            {
              gegl_buffer_set (buffer,&line,0,process,row,GEGL_AUTO_ROWSTRIDE);
              gegl_buffer_get (buffer,&line,1,babl_format ("R'G'B'A float"),row,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
            }
          for (gint x=0;x<w;x++) row[x*4+3]=values[(n-1)*w+x];
          if (ink_limit)
            for (gint x=0;x<w;x++)
              {
                gfloat total=values[x]+values[w+x]+values[2*w+x]+values[3*w+x];
                row[x*4]=1; row[x*4+1]=0; row[x*4+2]=0.25f;
                row[x*4+3]=total*100.f>ink_limit+0.001f ? 0.85f : 0;
              }
          /* Composite spot plates over paper. This is a tint preview, not
           * a calibrated press simulation or a change to the separations. */
          for (guint k=0;k<spot_count;k++)
            {
              gegl_buffer_get (spots[k].buffer,&line,1,spots[k].format,coverage,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
              for (gint x=0;x<w;x++)
                {
                  gfloat a=row[4*x+3], ink=coverage[x]*spots[k].opacity;
                  for (gint c=0;c<3;c++)
                    row[4*x+c]=(row[4*x+c]*a+1-a)*(1-ink*(1-spots[k].rgb[c]));
                  row[4*x+3]=1;
                }
            }
          gegl_buffer_set (buffer,&line,0,babl_format ("R'G'B'A float"),row,GEGL_AUTO_ROWSTRIDE);
        }
    }
  if (result)
    {
      gimp_image_add_layer (image,result,NULL,0,TRUE);
      set_id (r->data,"layerId","layer",gimp_item_get_id (GIMP_ITEM (result)));
    }
  else
    {
      gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_ITEM_PROPERTIES,"Separate Channels");
      for (gint k=n-1;k>=0;k--) gimp_image_add_channel (image,channels[k],NULL,0,TRUE);
      gimp_image_unset_selected_channels (image);
      gimp_image_undo_group_end (image);
      json_object_set_string_member (r->data,"setId",uid);
    }
  r->doc->revision++;
  return TRUE;
}
