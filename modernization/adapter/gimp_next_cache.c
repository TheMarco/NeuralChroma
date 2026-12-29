/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include <string.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include "gimp_next_cache.h"
#include "gimp_next_json.h"
#include "core/gimpimage.h"
#include "core/gimpitem.h"
#include "core/gimpparasitelist.h"

JsonObject *
snapshot_parasite_json (GimpItem    *item,
                        const gchar *name)
{
  const GimpParasite *parasite = gimp_item_parasite_find (item, name);
  guint32             size = 0;
  const gchar        *data;
  g_autoptr (JsonParser) parser = NULL;
  JsonNode           *root;

  if (! parasite)
    return NULL;
  data = gimp_parasite_get_data (parasite, &size);
  if (! data || size == 0)
    return NULL;
  while (size > 0 && data[size - 1] == '\0')
    size--;
  if (size == 0)
    return NULL;
  parser = json_parser_new ();
  if (! json_parser_load_from_data (parser, data, (gssize) size, NULL))
    return NULL;
  root = json_parser_get_root (parser);
  if (! root || ! JSON_NODE_HOLDS_OBJECT (root))
    return NULL;
  return json_object_ref (json_node_get_object (root));
}

void
attach_parasite_json (GimpItem    *item,
                      const gchar *name,
                      JsonObject  *obj,
                      gboolean     push_undo)
{
  g_autoptr (JsonGenerator) gen = json_generator_new ();
  JsonNode                 *root = json_node_new (JSON_NODE_OBJECT);
  g_autofree gchar         *json = NULL;
  GimpParasite             *parasite;

  json_node_set_object (root, obj);
  json_generator_set_root (gen, root);
  json = json_generator_to_data (gen, NULL);
  json_node_free (root);
  parasite = gimp_parasite_new (name,
                                GIMP_PARASITE_PERSISTENT | GIMP_PARASITE_UNDOABLE,
                                (guint32) strlen (json) + 1, json);
  /* GIMP 3.2.8 ends an undo group on attached items with undoable
   * metadata even when push_undo is false. Load-time normalization must
   * replace the local value without touching the document history. */
  if (! push_undo && gimp_item_is_attached (item))
    gimp_parasite_list_add (gimp_item_get_parasites (item), parasite);
  else
    gimp_item_parasite_attach (item, parasite, push_undo);
  gimp_parasite_free (parasite);
}


/* The persistent source is immutable. Layer duplication and undo only copy
 * metadata. Editing one independent copy creates a new key. */
#define CACHE_PREFIX "nc-source-v2-"

static gchar *
cache_key (JsonObject *meta)
{
  const gchar *hash = meta ? get_string (meta, "sourceHash") : NULL;
  if (! hash || strlen (hash) != 64 || strspn (hash, "0123456789abcdef") != 64)
    return NULL;
  return g_strconcat (CACHE_PREFIX, hash, NULL);
}

const GimpParasite *
nc_cache_find (GimpItem *item)
{
  g_autoptr (JsonObject) meta = snapshot_parasite_json (item, SMART_META);
  g_autofree gchar *key = cache_key (meta);
  return key ? gimp_image_parasite_find (gimp_item_get_image (item), key)
             : gimp_item_parasite_find (item, SMART_DATA);
}

gchar *
nc_cache_store (GimpImage *image, GBytes *bytes, gboolean undo)
{
  gchar *hash = g_compute_checksum_for_bytes (G_CHECKSUM_SHA256, bytes);
  g_autofree gchar *key = g_strconcat (CACHE_PREFIX, hash, NULL);
  if (! gimp_image_parasite_find (image, key))
    {
      GimpParasite *p = gimp_parasite_new (key, GIMP_PARASITE_PERSISTENT | GIMP_PARASITE_UNDOABLE,
                                           g_bytes_get_size (bytes), g_bytes_get_data (bytes, NULL));
      gimp_image_parasite_attach (image, p, undo);
      gimp_parasite_free (p);
    }
  return hash;
}

/* A duplicated project can diverge before its layers are copied back.
 * smart.apply updates every instance of one ID atomically, so that ID
 * must never refer to two source versions in the same image. Walk from
 * the bottom: existing layers precede the newly inserted top-level roots.
 * Only conflicting sources get a new ID, shared by all their instances. */
static void
separate_source_versions (GList    *layers,
                          gboolean  undo)
{
  g_autoptr (GHashTable) originals = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, g_free);
  g_autoptr (GHashTable) replacements = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, g_free);

  for (GList *l = g_list_last (layers); l; l = l->prev)
    {
      g_autoptr (JsonObject) meta = snapshot_parasite_json (l->data, SMART_META);
      const gchar *id = meta ? get_string (meta, "id") : NULL;
      const gchar *version = meta ? get_string (meta, "version") : NULL;
      const gchar *hash = meta ? get_string (meta, "sourceHash") : NULL;
      const gchar *original;
      g_autofree gchar *source = NULL;

      if (! id || ! version || ! g_uuid_string_is_valid (id) || ! g_uuid_string_is_valid (version))
        continue;
      source = g_strconcat (version, ":", hash ? hash : "", NULL);
      original = g_hash_table_lookup (originals, id);
      if (! original)
        g_hash_table_insert (originals, g_strdup (id), g_steal_pointer (&source));
      else if (! g_str_equal (source, original))
        {
          g_autofree gchar *key = g_strconcat (id, ":", source, NULL);
          gchar *replacement = g_hash_table_lookup (replacements, key);
          if (! replacement)
            {
              replacement = g_uuid_string_random ();
              g_hash_table_insert (replacements, g_steal_pointer (&key), replacement);
            }
          json_object_set_string_member (meta, "id", replacement);
          attach_parasite_json (l->data, SMART_META, meta, undo);
        }
    }
}

/* Normalize older XCFs on load without dirtying them or adding history. */
void
nc_cache_import_legacy (GimpImage *image)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  for (GList *l = layers; l; l = l->next)
    {
      const GimpParasite *p = gimp_item_parasite_find (l->data, SMART_DATA);
      if (p)
        {
          g_autoptr (JsonObject) meta = snapshot_parasite_json (l->data, SMART_META);
          guint32 size;
          gconstpointer data = gimp_parasite_get_data (p, &size);
          if (meta && data && size && size <= SMART_XCF_LIMIT)
            {
              g_autoptr (GBytes) bytes = g_bytes_new_static (data, size);
              g_autofree gchar *hash = nc_cache_store (image, bytes, FALSE);
              json_object_set_string_member (meta, "sourceHash", hash);
              attach_parasite_json (l->data, SMART_META, meta, FALSE);
              gimp_item_parasite_detach (l->data, SMART_DATA, FALSE);
            }
        }
    }
  separate_source_versions (layers, FALSE);
}

static GHashTable *
references (GimpImage *image)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  GHashTable *keys = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);
  for (GList *l = layers; l; l = l->next)
    {
      g_autoptr (JsonObject) meta = snapshot_parasite_json (l->data, SMART_META);
      gchar *key = cache_key (meta);
      if (key) g_hash_table_add (keys, key);
    }
  return keys;
}

void
nc_cache_copy_referenced (GimpImage *from, GimpImage *to, gboolean undo)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (to);
  g_autoptr (GHashTable) keys = references (to);
  GHashTableIter iter;
  gpointer key;
  separate_source_versions (layers, undo);
  g_hash_table_iter_init (&iter, keys);
  while (g_hash_table_iter_next (&iter, &key, NULL))
    if (! gimp_image_parasite_find (to, key))
      {
        const GimpParasite *p = gimp_image_parasite_find (from, key);
        if (p) gimp_image_parasite_attach (to, p, undo);
      }
}

/* Called inside the edit's undo group. The last reference releases the
 * source from the XCF. Undo restores its bytes before restoring the layer. */
void
nc_cache_prune (GimpImage *image)
{
  g_auto (GStrv) names = gimp_image_parasite_list (image);
  g_autoptr (GHashTable) keys = NULL;
  for (guint i = 0; names[i]; i++)
    if (g_str_has_prefix (names[i], CACHE_PREFIX))
      {
        if (! keys) keys = references (image);
        if (! g_hash_table_contains (keys, names[i]))
          gimp_image_parasite_detach (image, names[i], TRUE);
      }
}

/* Removal runs inside GIMP's own undo group. Observe it only during
 * destructive commands, never during undo/redo. Starting an outer group
 * before argument validation would dirty the image and clear redo on error. */
static void
layer_removed (GimpItem *item, GimpImage *image)
{
  nc_cache_prune (image);
}

GPtrArray *
nc_cache_watch_removals (GimpImage *image)
{
  g_autoptr (GList) layers = gimp_image_get_layer_list (image);
  GPtrArray *watched = g_ptr_array_new_with_free_func (g_object_unref);
  for (GList *l = layers; l; l = l->next)
    if (gimp_item_parasite_find (l->data, SMART_META))
      {
        g_ptr_array_add (watched, g_object_ref (l->data));
        g_signal_connect (l->data, "removed", G_CALLBACK (layer_removed), image);
      }
  return watched;
}

void
nc_cache_unwatch (GimpImage *image, GPtrArray *watched)
{
  for (guint i = 0; i < watched->len; i++)
    g_signal_handlers_disconnect_by_func (g_ptr_array_index (watched, i), layer_removed, image);
  g_ptr_array_unref (watched);
}
