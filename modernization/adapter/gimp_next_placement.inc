/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "core/gimp-transform-utils.h"

/* Stored clockwise, in normalized layer coordinates. Each shared instance
 * keeps its own destination, even after replacing the underlying artwork. */
static gboolean
smart_quad (JsonObject *meta, gdouble q[8])
{
  JsonNode *node=meta ? json_object_get_member (meta,"quad") : NULL;
  JsonArray *points;
  if (! node || ! JSON_NODE_HOLDS_ARRAY (node)) return FALSE;
  points=json_node_get_array (node);
  if (json_array_get_length (points)!=8) return FALSE;
  for (gint i=0;i<8;i++)
    {
      JsonNode *n=json_array_get_element (points,i);
      if (json_node_get_value_type (n)!=G_TYPE_DOUBLE && json_node_get_value_type (n)!=G_TYPE_INT64) return FALSE;
      q[i]=json_node_get_double (n);
      if (! isfinite (q[i]) || q[i]<0 || q[i]>1) return FALSE;
    }
  for (gint i=0;i<8;i+=2)
    {
      gint j=(i+2)%8,k=(i+4)%8;
      if ((q[j]-q[i])*(q[k+1]-q[i+1])-(q[j+1]-q[i+1])*(q[k]-q[i])<1e-5) return FALSE;
    }
  return TRUE;
}

static void
smart_set_quad (GimpItem *item, JsonObject *args)
{
  g_autoptr (JsonObject) meta=snapshot_parasite_json (item,SMART_META);
  json_object_set_member (meta,"quad",json_node_copy (json_object_get_member (args,"quad")));
  attach_parasite_json (item,SMART_META,meta,TRUE);
}
