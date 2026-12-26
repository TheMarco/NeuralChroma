/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include "gimp_next_request.h"

gboolean
fail (Request     *r,
      const gchar *code,
      const gchar *message,
      const gchar *target)
{
  r->error = json_object_new ();
  json_object_set_string_member (r->error, "code", code);
  json_object_set_string_member (r->error, "message", message);
  json_object_set_string_member (r->error, "target", target);
  return FALSE;
}

gboolean
invalid (Request     *r,
         const gchar *target)
{
  return fail (r, "INVALID_ARGUMENT", "Missing or invalid argument", target);
}

gboolean
native_error (Request     *r,
              GError      *error,
              const gchar *target)
{
  const gchar *code = "FAILED";

  if (g_error_matches (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_TARGET_LOCKED))
    code = "TARGET_LOCKED";
  else if (g_error_matches (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT))
    code = "INVALID_ARGUMENT";
  else if (g_error_matches (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_SOURCE))
    {
      code = "INVALID_ARGUMENT";
      if (str_eq (r->command, "document.save"))
        code = r->doc->protected_open ? "PROTECTED_DOCUMENT" : "IMPORTED_DOCUMENT";
    }

  fail (r, code, error ? error->message : "GIMP operation failed", target);
  g_clear_error (&error);
  return FALSE;
}

gboolean
valid_name (const gchar *name)
{
  return name && *name && strlen (name) <= 256 && g_utf8_validate (name, -1, NULL);
}

gboolean
valid_hex (const gchar *color)
{
  return color && color[0] == '#' && strlen (color) == 7 &&
         strspn (color + 1, "0123456789abcdefABCDEF") == 6;
}

gboolean
valid_fill (const gchar *fill)
{
  return fill && (str_eq (fill, "transparent") ||
                  str_eq (fill, "white") || str_eq (fill, "black"));
}

gboolean
enum_by_nick (GType        type,
              const gchar *nick,
              gint        *value)
{
  GEnumClass *klass = g_type_class_ref (type);
  GEnumValue *entry;
  gboolean    found;

  /* Compatibility with PSD imports from earlier desktop versions. */
  if (type == GIMP_TYPE_LAYER_MODE)
    {
      if (g_strcmp0 (nick, "hsl-hue") == 0)
        nick = "hsv-hue";
      else if (g_strcmp0 (nick, "hsl-saturation") == 0)
        nick = "hsv-saturation";
    }
  entry = nick ? g_enum_get_value_by_nick (klass, nick) : NULL;
  found = entry != NULL;

  if (found)
    *value = entry->value;
  g_type_class_unref (klass);
  return found;
}

gboolean
optional_offset (JsonObject  *args,
                 const gchar *key,
                 gint        *value)
{
  gint64 offset;

  if (! json_object_has_member (args, key))
    return TRUE;
  if (! get_int (args, key, &offset) ||
      offset < -GIMP_MAX_IMAGE_SIZE || offset > GIMP_MAX_IMAGE_SIZE)
    return FALSE;
  *value = offset;
  return TRUE;
}
