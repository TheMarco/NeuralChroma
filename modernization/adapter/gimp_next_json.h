/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
#include <json-glib/json-glib.h>

const gchar *array_string (JsonArray *array, guint index);
const gchar *get_string (JsonObject *object, const gchar *key);
const gchar *optional_string (JsonObject *object, const gchar *key, const gchar *fallback);
gboolean get_bool (JsonObject *object, const gchar *key, gboolean *value);
gboolean get_int (JsonObject *object, const gchar *key, gint64 *value);
gboolean node_number (JsonNode *node, gdouble *value);
gboolean get_number (JsonObject *object, const gchar *key, gdouble *value);
void set_id (JsonObject *object, const gchar *key, const gchar *prefix, gint id);
gint parse_id (const gchar *value, const gchar *prefix);
