/* SPDX-License-Identifier: GPL-3.0-or-later */
typedef struct {
  gint kind;
  gboolean relative;
  gdouble v[36];
} NcColorMix;

static gboolean
nc_read_mix (JsonObject *args, NcColorMix *mix)
{
  const gchar *kind=get_string (args,"kind");
  JsonNode *node=json_object_get_member (args,"values");
  JsonArray *list;
  mix->kind=str_eq (kind,"channel-mixer")?1:str_eq (kind,"selective-color")?2:0;
  if (! mix->kind || ! node || ! JSON_NODE_HOLDS_ARRAY (node)) return FALSE;
  list=json_node_get_array (node);
  if (json_array_get_length (list)!=(mix->kind==1?12:36)) return FALSE;
  if (mix->kind==2 && ! get_bool (args,"relative",&mix->relative)) return FALSE;
  for (guint i=0;i<json_array_get_length (list);i++)
    {
      JsonNode *value=json_array_get_element (list,i);
      if (json_node_get_value_type (value)!=G_TYPE_DOUBLE && json_node_get_value_type (value)!=G_TYPE_INT64) return FALSE;
      mix->v[i]=json_node_get_double (value)/100;
      if (! isfinite (mix->v[i]) || fabs (mix->v[i])>(mix->kind==1?2:1)) return FALSE;
    }
  return TRUE;
}

static void
nc_color_mix (NcColorMix *mix, const gfloat *src, gfloat *dst)
{
  gfloat r=src[0],g=src[1],b=src[2],hi=MAX (r,MAX (g,b)),lo=MIN (r,MIN (g,b)),mid=r+g+b-hi-lo;
  const gfloat weights[]={r-mid,mid-b,g-mid,mid-r,b-mid,mid-g,2*lo-1,1-fabsf (hi+lo-1),1-2*hi};
  dst[3]=src[3];
  for (gint c=0;c<3;c++)
    {
      const gdouble *v=mix->v+4*c;
      gdouble out=src[c];
      if (mix->kind==1)
        out=r*v[0]+g*v[1]+b*v[2]+v[3];
      else
        for (gint k=0;k<9;k++)
          if (weights[k]>0)
            {
              gdouble ink=mix->v[k*4+c],black=mix->v[k*4+3];
              gdouble change=ink*(1-black)+black;
              if (mix->relative) change*=change>0?src[c]:1-src[c];
              out-=weights[k]*change;
            }
      dst[c]=CLAMP (out,0,1);
    }
}

static gboolean
revise_mix (Request *r)
{
  GimpLayer *layer=lookup_layer (r,"layerId");
  g_autoptr (JsonObject) adj=NULL;
  NcColorMix mix={0};
  if (! layer) return FALSE;
  adj=snapshot_parasite_json (GIMP_ITEM (layer),ADJUSTMENT_PARASITE_NAME);
  if (! adj || ! str_eq (get_string (adj,"kind"),get_string (r->args,"kind")) || ! nc_read_mix (r->args,&mix))
    return invalid (r,"values");
  if (gimp_item_is_content_locked (GIMP_ITEM (layer),NULL)) return fail (r,"TARGET_LOCKED","Layer locked","layerId");
  json_object_set_member (adj,"values",json_node_copy (json_object_get_member (r->args,"values")));
  json_object_set_boolean_member (adj,"relative",mix.relative);
  attach_parasite_json (GIMP_ITEM (layer),ADJUSTMENT_PARASITE_NAME,adj,TRUE);
  gimp_drawable_update (GIMP_DRAWABLE (layer),0,0,-1,-1);
  r->doc->revision++;
  return TRUE;
}
