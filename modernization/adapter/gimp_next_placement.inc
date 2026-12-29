/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "core/gimp-transform-utils.h"

/* Destination of the source's TL, TR, BR and BL corners in normalized
 * layer coordinates. Mirroring reverses winding, but never crosses edges. */
static const gdouble smart_identity[8] = { 0, 0, 1, 0, 1, 1, 0, 1 };

static gboolean
smart_quad (JsonObject *meta, gdouble q[8])
{
  JsonNode *node=meta ? json_object_get_member (meta,"quad") : NULL;
  JsonArray *points;
  gboolean positive = FALSE;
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
      gdouble cross = (q[j]-q[i])*(q[k+1]-q[i+1])-(q[j+1]-q[i+1])*(q[k]-q[i]);
      if (fabs (cross) < 1e-5 || (i && positive != (cross > 0))) return FALSE;
      positive = cross > 0;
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

static void
orient_smart_placement (GimpItem    *item,
                        const gchar *direction)
{
  g_autoptr (JsonObject) meta = snapshot_parasite_json (item, SMART_META);
  g_autoptr (JsonArray) points = json_array_new ();
  gdouble q[8];

  if (! meta || ! gimp_item_is_attached (item)) return;
  if (! smart_quad (meta, q))
    {
      if (json_object_has_member (meta, "quad")) return;
      memcpy (q, smart_identity, sizeof q);
    }

  for (gint i = 0; i < 8; i += 2)
    {
      gdouble x = q[i], y = q[i + 1];
      if (str_eq (direction, "cw"))       { x = 1 - q[i + 1]; y = q[i]; }
      else if (str_eq (direction, "ccw")) { x = q[i + 1]; y = 1 - q[i]; }
      else
        {
          if (! str_eq (direction, "vertical"))   x = 1 - x;
          if (! str_eq (direction, "horizontal")) y = 1 - y;
        }
      json_array_add_double_element (points, x);
      json_array_add_double_element (points, y);
    }
  json_object_set_array_member (meta, "quad", g_steal_pointer (&points));
  attach_parasite_json (item, SMART_META, meta, TRUE);
}
