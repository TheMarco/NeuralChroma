/* SPDX-License-Identifier: GPL-3.0-or-later
 * Named history sources belong to one document incarnation. Duplicate
 * images own independent, copy-on-write tiles, never undo-stack pointers. */
typedef struct
{
  gchar      *id;
  gchar      *name;
  guint64     revision;
  GimpImage  *image;
  GHashTable *layers; /* original item id -> borrowed snapshot layer */
} HistorySource;

static void
history_source_free (gpointer data)
{
  HistorySource *s = data;

  g_hash_table_unref (s->layers);
  g_object_unref (s->image);
  g_free (s->name);
  g_free (s->id);
  g_free (s);
}

static HistorySource *
history_source_find (Document    *doc,
                     const gchar *id)
{
  for (guint i = 0; doc->history_sources && i < doc->history_sources->len; i++)
    {
      HistorySource *s = g_ptr_array_index (doc->history_sources, i);
      if (str_eq (s->id, id)) return s;
    }
  return NULL;
}

static JsonArray *
history_source_list (Document *doc)
{
  JsonArray *array = json_array_new ();

  for (guint i = 0; doc->history_sources && i < doc->history_sources->len; i++)
    {
      HistorySource *s = g_ptr_array_index (doc->history_sources, i);
      JsonObject *entry = json_object_new ();
      json_object_set_string_member (entry, "id", s->id);
      json_object_set_string_member (entry, "name", s->name);
      json_object_set_int_member (entry, "revision", s->revision);
      json_array_add_object_element (array, entry);
    }
  return array;
}

static gboolean
history_source_manage (Request *r)
{
  Document *doc = r->doc;
  const gchar *action = get_string (r->args, "action");
  const gchar *name = get_string (r->args, "name");
  HistorySource *s = history_source_find (doc, get_string (r->args, "snapshotId"));
  gboolean create = str_eq (action, "create");

  if (! create && ! str_eq (action, "delete") && ! str_eq (action, "rename"))
    return invalid (r, "action");
  if (! create && ! s)
    return fail (r, "INVALID_TARGET", "Snapshot no longer exists", "snapshotId");
  if (str_eq (action, "delete"))
    {
      g_ptr_array_remove (doc->history_sources, s);
      return snapshot (r);
    }
  if (! valid_name (name)) return invalid (r, "name");
  for (guint i = 0; doc->history_sources && i < doc->history_sources->len; i++)
    {
      HistorySource *other = g_ptr_array_index (doc->history_sources, i);
      if ((create || s != other) && str_eq (other->name, name))
        return fail (r, "INVALID_ARGUMENT", "Choose a different snapshot name", "name");
    }
  if (create)
    {
      GimpImage *copy = duplicate_with_comps (doc->image);
      g_autoptr (GList) originals = NULL;
      g_autoptr (GList) copies = NULL;
      GList *a, *b;

      if (! copy) return fail (r, "FAILED", "Could not capture the document", "document");
      if (! doc->history_sources)
        doc->history_sources = g_ptr_array_new_with_free_func (history_source_free);
      s = g_new0 (HistorySource, 1);
      s->id = g_uuid_string_random ();
      s->image = copy;
      s->revision = doc->revision;
      s->layers = g_hash_table_new (g_direct_hash, g_direct_equal);
      originals = gimp_image_get_layer_list (doc->image);
      copies = gimp_image_get_layer_list (copy);
      for (a = originals, b = copies; a && b; a = a->next, b = b->next)
        g_hash_table_insert (s->layers, GINT_TO_POINTER (gimp_item_get_id (a->data)), b->data);
      if (a || b)
        {
          history_source_free (s);
          return fail (r, "FAILED", "Could not match all snapshot layers", "document");
        }
      g_ptr_array_insert (doc->history_sources, 0, s);
    }
  g_free (s->name);
  s->name = g_strdup (name);
  json_object_set_string_member (r->data, "snapshotId", s->id);
  return snapshot (r);
}
