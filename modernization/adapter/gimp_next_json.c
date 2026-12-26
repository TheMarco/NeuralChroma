/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include <math.h>
#include <string.h>
#include "gimp_next_json.h"

/* Check JSON types before reading them. Malformed input must not trigger
 * GLib precondition diagnostics or silently turn into a zero/false edit.
 */
const gchar *
array_string (JsonArray *array,
              guint      index)
{
  JsonNode *node = json_array_get_element (array, index);

  return node && JSON_NODE_HOLDS_VALUE (node) && json_node_get_value_type (node) == G_TYPE_STRING
         ? json_node_get_string (node) : NULL;
}

const gchar *
get_string (JsonObject  *object,
            const gchar *key)
{
  JsonNode *node = json_object_get_member (object, key);

  if (! node || json_node_get_value_type (node) != G_TYPE_STRING)
    return NULL;
  return json_node_get_string (node);
}

/* A malformed optional field must not select the default. */
const gchar *
optional_string (JsonObject  *object,
                 const gchar *key,
                 const gchar *fallback)
{
  return json_object_has_member (object, key) ? get_string (object, key) : fallback;
}

gboolean
get_bool (JsonObject  *object,
          const gchar *key,
          gboolean    *value)
{
  JsonNode *node = json_object_get_member (object, key);

  if (! node || json_node_get_value_type (node) != G_TYPE_BOOLEAN)
    return FALSE;
  *value = json_node_get_boolean (node);
  return TRUE;
}

gboolean
get_int (JsonObject  *object,
         const gchar *key,
         gint64      *value)
{
  JsonNode *node = json_object_get_member (object, key);

  if (! node || json_node_get_value_type (node) != G_TYPE_INT64)
    return FALSE;
  *value = json_node_get_int (node);
  return TRUE;
}

gboolean
node_number (JsonNode *node,
             gdouble  *value)
{
  if (! node || (json_node_get_value_type (node) != G_TYPE_DOUBLE &&
                 json_node_get_value_type (node) != G_TYPE_INT64))
    return FALSE;
  *value = json_node_get_double (node);
  return isfinite (*value);
}

gboolean
get_number (JsonObject  *object,
            const gchar *key,
            gdouble     *value)
{
  return node_number (json_object_get_member (object, key), value);
}

void
set_id (JsonObject  *object,
        const gchar *key,
        const gchar *prefix,
        gint         id)
{
  g_autofree gchar *name = g_strdup_printf ("%s-%d", prefix, id);

  json_object_set_string_member (object, key, name);
}

gint
parse_id (const gchar *value,
          const gchar *prefix)
{
  guint64 id;

  if (! value || ! g_str_has_prefix (value, prefix) ||
      ! g_ascii_string_to_unsigned (value + strlen (prefix), 10, 1, G_MAXINT, &id, NULL))
    return 0;
  return id;
}
