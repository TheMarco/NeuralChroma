/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include <string.h>
#include "gimp_next_slices.h"

static const gchar *
get_string (JsonObject *o, const gchar *key)
{
  JsonNode *n = json_object_get_member (o, key);
  return n && json_node_get_value_type (n) == G_TYPE_STRING ? json_node_get_string (n) : NULL;
}

static gboolean
get_int (JsonObject *o, const gchar *key, gint64 *value)
{
  JsonNode *n = json_object_get_member (o, key);
  if (!n || json_node_get_value_type (n) != G_TYPE_INT64)
    return FALSE;
  *value = json_node_get_int (n);
  return TRUE;
}

/* Stored rectangles may predate a resize. Intersect with the canvas
 * using subtraction to avoid overflow. New edits and exports stay strict. */
gboolean
nc_web_rect (gint width, gint height, JsonObject *o, GeglRectangle *bounds, gboolean clip)
{
  gint64 x, y, w, h, q;
  const gchar *fmt = get_string (o,"format");
  if ((g_strcmp0 (fmt, "png") && g_strcmp0 (fmt, "jpeg") && g_strcmp0 (fmt, "webp")) ||
      ! get_int (o,"quality",&q) || q < 1 || q > 100 ||
      ! get_int (o,"x",&x) || x < 0 || x >= width ||
      ! get_int (o,"y",&y) || y < 0 || y >= height ||
      ! get_int (o,"width",&w) || w < 1 || (!clip && w > width - x) ||
      ! get_int (o,"height",&h) || h < 1 || (!clip && h > height - y))
    return FALSE;
  *bounds = (GeglRectangle) { x, y, MIN (w, width - x), MIN (h, height - y) };
  return TRUE;
}

JsonArray *
nc_web_slices (gint width, gint height, JsonArray *list, gboolean clip)
{
  g_autoptr (JsonArray) clean = json_array_new ();
  if (!clip && json_array_get_length (list) > 64) return NULL;
  for (guint i = 0; i < MIN (64u, json_array_get_length (list)); i++)
    {
      JsonObject *item;
      gboolean duplicate = FALSE;
      const gchar *keys[] = {"id","name","x","y","width","height","format","quality"};
      GeglRectangle b;
      JsonNode *node = json_array_get_element (list, i);
      JsonObject *o = JSON_NODE_HOLDS_OBJECT (node) ? json_node_get_object (node) : NULL;
      const gchar *name = o ? get_string (o,"name") : NULL;
      const gchar *id = o ? get_string (o,"id") : NULL;
      if (! name || ! *name || strlen (name) > 512 || ! id || ! *id ||
          strlen (id) > 128 || ! nc_web_rect (width, height, o, &b, clip))
        {
          if (clip) continue;
          return NULL;
        }
      for (guint j = 0; j < json_array_get_length (clean); j++)
        if (g_str_equal (id, get_string (json_array_get_object_element (clean, j), "id")))
          duplicate = TRUE;
      if (duplicate)
        {
          if (clip) continue;
          return NULL;
        }
      item = json_object_new ();
      for (guint k = 0; k < G_N_ELEMENTS (keys); k++)
        json_object_set_member (item,keys[k],json_node_copy (json_object_get_member (o,keys[k])));
      json_object_set_int_member (item, "width", b.width);
      json_object_set_int_member (item, "height", b.height);
      json_array_add_object_element (clean,item);
    }
  return g_steal_pointer (&clean);
}
