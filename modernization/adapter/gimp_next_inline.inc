/* SPDX-License-Identifier: GPL-3.0-or-later
 * Inline ranges use Unicode scalar offsets. Pango uses UTF-8 byte indices.
 * Produce markup here, never accept arbitrary markup from the webview. */
static gchar *
inline_markup (JsonNode *node, const gchar *content)
{
  JsonArray *runs;
  g_autoptr (GString) text = g_string_new ("<markup>");
  const gchar *cursor = content;
  glong n, at = 0;
  if (! content || ! node || ! JSON_NODE_HOLDS_ARRAY (node)) return NULL;
  runs = json_node_get_array (node);
  if (json_array_get_length (runs) > 256) return NULL;
  n = g_utf8_strlen (content, -1);
  for (guint i=0; i<json_array_get_length (runs); i++)
    {
      JsonNode *entry = json_array_get_element (runs, i);
      JsonObject *run;
      const gchar *ink, *font, *start, *end;
      g_autofree gchar *gap = NULL, *value = NULL;
      gint64 a,b;
      gdouble size;
      const gchar *flags[] = {"bold","italic","underline","strike"};
      const gchar *attrs[] = {" weight=\"bold\"", " style=\"italic\"", " underline=\"single\"", " strikethrough=\"true\""};
      if (! entry || ! JSON_NODE_HOLDS_OBJECT (entry)) return NULL;
      run=json_node_get_object (entry);
      if (! get_int (run,"start",&a) || ! get_int (run,"end",&b) ||
          a<at || b<=a || b>n) return NULL;
      start=g_utf8_offset_to_pointer (cursor,a-at);
      end=g_utf8_offset_to_pointer (start,b-a);
      gap=g_markup_escape_text (cursor,start-cursor);
      value=g_markup_escape_text (start,end-start);
      g_string_append (text,gap);
      g_string_append (text,"<span");
      ink=get_string (run,"colorHex");
      font=get_string (run,"font");
      if (json_object_has_member (run,"colorHex"))
        {
          if (! valid_hex (ink)) return NULL;
          g_string_append_printf (text," foreground=\"%s\"",ink);
        }
      if (json_object_has_member (run,"font"))
        {
          g_autofree gchar *escaped=NULL;
          if (! valid_name (font)) return NULL;
          escaped=g_markup_escape_text (font,-1);
          g_string_append_printf (text," font_family=\"%s\"",escaped);
        }
      if (json_object_has_member (run,"fontSize"))
        {
          if (! get_number (run,"fontSize",&size) || size<4 || size>1000) return NULL;
          g_string_append_printf (text," size=\"%d\"",(gint)round(size*PANGO_SCALE));
        }
      for (guint k=0;k<G_N_ELEMENTS (flags);k++)
        if (json_object_has_member (run,flags[k]))
          {
            gboolean yes;
            if (! get_bool (run,flags[k],&yes)) return NULL;
            if (yes) g_string_append (text,attrs[k]);
          }
      g_string_append_printf (text,">%s</span>",value);
      at=b;
      cursor=end;
    }
  {
    g_autofree gchar *tail=g_markup_escape_text (cursor,-1);
    g_string_append_printf (text,"%s</markup>",tail);
  }
  if (! pango_parse_markup (text->str,-1,0,NULL,NULL,NULL,NULL)) return NULL;
  return g_string_free (g_steal_pointer (&text),FALSE);
}

static void
snapshot_inline (JsonObject *result, const gchar *markup)
{
  PangoAttrList *attrs = NULL;
  PangoAttrIterator *iter;
  g_autofree gchar *plain=NULL;
  g_autoptr (JsonArray) runs=json_array_new ();
  gint len;
  gboolean supported=TRUE;
  if (! markup || strlen (markup)>131072 ||
      ! pango_parse_markup (markup,-1,0,&attrs,&plain,NULL,NULL)) return;
  len=strlen (plain);
  iter=pango_attr_list_get_iterator (attrs);
  do
    {
      gint start,end;
      g_autoptr (JsonObject) run=json_object_new ();
      GSList *list;
      pango_attr_iterator_range (iter,&start,&end);
      end=MIN (len,end);
      if (start>=end) continue;
      list=pango_attr_iterator_get_attrs (iter);
      for (GSList *l=list;l;l=l->next)
        {
          PangoAttribute *a=l->data;
          switch (a->klass->type)
            {
            case PANGO_ATTR_FOREGROUND:
              {
                PangoColor c=((PangoAttrColor*)a)->color;
                gchar s[8];
                g_snprintf (s,sizeof(s),"#%02x%02x%02x",c.red/257,c.green/257,c.blue/257);
                json_object_set_string_member (run,"colorHex",s);
                break;
              }
            case PANGO_ATTR_SIZE:
              json_object_set_double_member (run,"fontSize",((PangoAttrSize*)a)->size/(gdouble)PANGO_SCALE);
              break;
            case PANGO_ATTR_FAMILY:
              json_object_set_string_member (run,"font",((PangoAttrString*)a)->value);
              break;
            case PANGO_ATTR_WEIGHT: json_object_set_boolean_member (run,"bold",((PangoAttrInt*)a)->value>=PANGO_WEIGHT_BOLD);break;
            case PANGO_ATTR_STYLE: json_object_set_boolean_member (run,"italic",((PangoAttrInt*)a)->value!=PANGO_STYLE_NORMAL);break;
            case PANGO_ATTR_UNDERLINE: json_object_set_boolean_member (run,"underline",((PangoAttrInt*)a)->value!=PANGO_UNDERLINE_NONE);break;
            case PANGO_ATTR_STRIKETHROUGH: json_object_set_boolean_member (run,"strike",((PangoAttrInt*)a)->value!=0);break;
            default: supported=FALSE;break;
            }
        }
      g_slist_free_full (list,(GDestroyNotify)pango_attribute_destroy);
      if (json_object_get_size (run))
        {
          json_object_set_int_member (run,"start",g_utf8_pointer_to_offset (plain,plain+start));
          json_object_set_int_member (run,"end",g_utf8_pointer_to_offset (plain,plain+end));
          json_array_add_object_element (runs,g_steal_pointer (&run));
        }
    }
  while (supported && json_array_get_length (runs)<=256 && pango_attr_iterator_next (iter));
  pango_attr_iterator_destroy (iter);
  pango_attr_list_unref (attrs);
  if (supported && json_array_get_length (runs)>0 && json_array_get_length (runs)<=256)
    {
      json_object_set_string_member (result,"content",plain);
      json_object_set_array_member (result,"styleRuns",g_steal_pointer (&runs));
    }
}
