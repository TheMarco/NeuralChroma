/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include "gimp_next_request.h"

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

void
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

static gint
cmp_str_ptr (gconstpointer a,
             gconstpointer b)
{
  const gchar *sa = *(const gchar * const *) a;
  const gchar *sb = *(const gchar * const *) b;

  return g_ascii_strcasecmp (sa ? sa : "", sb ? sb : "");
}

gboolean
list_fonts (Request *r)
{
  Gimp          *gimp = gimp_next_session_get_gimp (r->worker->session);
  GimpContainer *fonts = gimp ? gimp_data_factory_get_container (gimp->font_factory) : NULL;
  GPtrArray     *names = g_ptr_array_new ();
  JsonArray     *list = json_array_new ();
  gint           i;

  for (i = 0; fonts && i < gimp_container_get_n_children (fonts); i++)
    {
      GimpObject  *obj = gimp_container_get_child_by_index (fonts, i);
      const gchar *name = obj ? gimp_object_get_name (obj) : NULL;

      if (name && *name)
        g_ptr_array_add (names, (gpointer) name);
    }
  g_ptr_array_sort (names, cmp_str_ptr);
  for (i = 0; i < (gint) names->len; i++)
    {
      const gchar *name = g_ptr_array_index (names, i);

      if (i == 0 || g_strcmp0 (name, g_ptr_array_index (names, i - 1)) != 0)
        json_array_add_string_element (list, name);
    }
  g_ptr_array_unref (names);
  json_object_set_array_member (r->data, "fonts", list);
  return TRUE;
}

/* GIMP's Pango layout sizes the buffer before applying the text matrix.
 * Render the unrotated glyphs into a temporary layer, then size the final
 * buffer with the same affine transform as a canvas rotation. */
static void
render_rotated_title (GimpText      *text,
                      GimpTextLayer *layer,
                      gboolean       creation)
{
  GimpItem          *item = GIMP_ITEM (layer);
  GimpImage         *image = gimp_item_get_image (item);
  GimpText          *plain;
  GimpLayer         *source;
  GimpMatrix2        identity;
  GimpMatrix3        matrix;
  GimpColorProfile  *profile;
  GeglBuffer        *pixels;
  GeglRectangle      bounds;
  gint               x, y;
  gdouble            cx, cy;
  gdouble            angle = atan2 (text->transformation.coeff[1][0],
                                    text->transformation.coeff[0][0]);

  if (! gimp_item_is_attached (item) || ! gimp_item_is_text_layer (item))
    return;

  plain = GIMP_TEXT (gimp_config_duplicate (GIMP_CONFIG (text)));
  gimp_matrix2_identity (&identity);
  g_object_set (plain, "transformation", &identity, NULL);
  source = gimp_text_layer_new (image, plain);
  g_object_unref (plain);
  if (! source)
    return;

  cx = gimp_item_get_width (GIMP_ITEM (source)) * 0.5;
  cy = gimp_item_get_height (GIMP_ITEM (source)) * 0.5;
  gimp_matrix3_identity (&matrix);
  gimp_matrix3_translate (&matrix, -cx, -cy);
  gimp_matrix3_rotate (&matrix, angle);
  gimp_matrix3_translate (&matrix, cx, cy);
  pixels = gimp_drawable_transform_buffer_affine (
    GIMP_DRAWABLE (layer), gimp_get_user_context (image->gimp),
    gimp_drawable_get_buffer (GIMP_DRAWABLE (source)), 0, 0, &matrix,
    GIMP_TRANSFORM_FORWARD, GIMP_INTERPOLATION_CUBIC, GIMP_TRANSFORM_RESIZE_ADJUST,
    &profile, &x, &y, NULL);
  g_object_unref (source);
  if (! pixels)
    return;
  gimp_item_get_offset (item, &bounds.x, &bounds.y);
  /* Position the rotated box around the initial anchor once. Later text
   * edits keep its top-left corner, including any user translation. */
  if (creation)
    {
      bounds.x += x;
      bounds.y += y;
    }
  bounds.width = gegl_buffer_get_width (pixels);
  bounds.height = gegl_buffer_get_height (pixels);
  gimp_drawable_set_buffer_full (GIMP_DRAWABLE (layer), FALSE, NULL, pixels, &bounds, TRUE);
  g_object_unref (pixels);
}

static void
title_changed (GimpText      *text,
               GimpTextLayer *layer)
{
  render_rotated_title (text, layer, FALSE);
}

gboolean
has_text_rotation (GimpText *text)
{
  const GimpMatrix2 *m = &text->transformation;
  gdouble            c = m->coeff[0][0];
  gdouble            s = m->coeff[1][0];

  return fabs (1 - c) + fabs (s) > 1e-6 &&
         fabs (c * c + s * s - 1) < 1e-6 &&
         fabs (c - m->coeff[1][1]) < 1e-6 &&
         fabs (s + m->coeff[0][1]) < 1e-6;
}

static void (* native_text_rasterize) (GimpRasterizable *, gboolean);

static void
restore_rotated_text (GimpRasterizable *drawable,
                      gboolean          rasterized)
{
  GimpTextLayer *layer = GIMP_TEXT_LAYER (drawable);
  GimpText      *text = gimp_text_layer_get_text (layer);

  if (! rasterized && text && has_text_rotation (text) &&
      gimp_item_is_attached (GIMP_ITEM (layer)))
    render_rotated_title (text, layer, FALSE);
  else
    native_text_rasterize (drawable, rasterized);
}

static void (* native_text_convert) (GimpLayer *, GimpImage *, const Babl *,
                                     GimpColorProfile *, GimpColorProfile *,
                                     GeglDitherMethod, GeglDitherMethod, gboolean, GimpProgress *);

/* GIMP's text conversion undo renders again, using the profile active
 * mid-replay. That can change dark colors and quantized text. Retain
 * the actual buffer while keeping the layer editable. For a rotated or
 * masked title also avoid resizing its bounds or mask during conversion. */
static void
convert_text_pixels (GimpLayer        *layer,
                     GimpImage        *image,
                     const Babl       *format,
                     GimpColorProfile *src_profile,
                     GimpColorProfile *dest_profile,
                     GeglDitherMethod  dither,
                     GeglDitherMethod  mask_dither,
                     gboolean          push_undo,
                     GimpProgress     *progress)
{
  GimpText *text = gimp_text_layer_get_text (GIMP_TEXT_LAYER (layer));

  if (text && gimp_item_is_text_layer (GIMP_ITEM (layer)) && dither == GEGL_DITHER_NONE)
    {
      if (push_undo)
        gimp_image_undo_push_drawable_mod (gimp_item_get_image (GIMP_ITEM (layer)), NULL,
                                           GIMP_DRAWABLE (layer), FALSE);
      push_undo = FALSE;
      if (has_text_rotation (text) || gimp_layer_get_mask (layer))
        {
          GimpLayerClass *parent = g_type_class_peek (GIMP_TYPE_LAYER);

          parent->convert_type (layer, image, format, src_profile, dest_profile,
                                dither, mask_dither, FALSE, progress);
          return;
        }
    }
  native_text_convert (layer, image, format, src_profile, dest_profile,
                       dither, mask_dither, push_undo, progress);
}

static void
track_title_rotation (GimpText  *text,
                      GimpLayer *layer)
{
  if (has_text_rotation (text))
    {
      g_signal_handlers_disconnect_by_func (text, title_changed, layer);
      g_signal_connect_object (text, "changed", G_CALLBACK (title_changed), layer, G_CONNECT_AFTER);
    }
}


/* Apply the same single-replacement rule as reflowType in the editor.
 * Offsets here are bytes in decoded UTF-8, never offsets in escaped markup.
 * Preserve Pango attributes that the inline style picker cannot express. */
typedef struct
{
  GString     *out;
  gsize        offset;
  gsize        start;
  gsize        end;
  gsize        inherit;
  const gchar *replacement;
} MarkupEdit;

static void
markup_edit_start (GMarkupParseContext *context,
                   const gchar         *name,
                   const gchar        **keys,
                   const gchar        **values,
                   gpointer             data,
                   GError             **error)
{
  MarkupEdit *edit = data;

  if (! strcmp (name, "nc-root")) return;
  g_string_append_printf (edit->out, "<%s", name);
  for (guint i = 0; keys[i]; i++)
    {
      g_autofree gchar *escaped = g_markup_escape_text (values[i], -1);
      g_string_append_printf (edit->out, " %s=\"%s\"", keys[i], escaped);
    }
  g_string_append_c (edit->out, '>');
}

static void
markup_edit_end (GMarkupParseContext *context,
                 const gchar         *name,
                 gpointer             data,
                 GError             **error)
{
  MarkupEdit *edit = data;

  if (strcmp (name, "nc-root"))
    g_string_append_printf (edit->out, "</%s>", name);
}

static void
markup_edit_text (GMarkupParseContext *context,
                  const gchar         *str,
                  gsize                length,
                  gpointer             data,
                  GError             **error)
{
  MarkupEdit *edit = data;
  gsize begin = edit->offset, end = begin + length;

  if (begin < edit->start)
    {
      g_autofree gchar *part = g_markup_escape_text (str, MIN (length, edit->start - begin));
      g_string_append (edit->out, part);
    }
  if (begin <= edit->inherit && edit->inherit < end)
    g_string_append (edit->out, edit->replacement);
  if (end > edit->end)
    {
      gsize skip = MAX (begin, edit->end) - begin;
      g_autofree gchar *part = g_markup_escape_text (str + skip, length - skip);
      g_string_append (edit->out, part);
    }
  edit->offset = end;
}

static gchar *
reflow_markup (const gchar *markup, const gchar *content)
{
  static const GMarkupParser parser = { markup_edit_start, markup_edit_end, markup_edit_text };
  g_autoptr (GMarkupParseContext) context = NULL;
  g_autoptr (GString) out = g_string_new (NULL);
  g_autofree gchar *plain = NULL, *replacement = NULL, *result = NULL;
  const gchar *left, *old_end, *new_end;
  MarkupEdit edit = { 0 };

  if (! content) return g_strdup (markup);
  if (! pango_parse_markup (markup, -1, 0, NULL, &plain, NULL, NULL)) return NULL;
  if (! strcmp (plain, content)) return g_strdup (markup);
  if (! *plain) return g_markup_printf_escaped ("<markup>%s</markup>", content);

  left = plain;
  while (*left && g_utf8_get_char (left) == g_utf8_get_char (content + (left - plain)))
    left = g_utf8_next_char (left);
  old_end = plain + strlen (plain);
  new_end = content + strlen (content);
  while (old_end > left && new_end - content > left - plain &&
         g_utf8_get_char (g_utf8_prev_char (old_end)) == g_utf8_get_char (g_utf8_prev_char (new_end)))
    {
      old_end = g_utf8_prev_char (old_end);
      new_end = g_utf8_prev_char (new_end);
    }

  edit.out = out;
  edit.start = left - plain;
  edit.end = old_end - plain;
  /* A replacement inherits the first replaced character. A pure insertion
   * inherits the character to its left, or the first at the beginning. */
  edit.inherit = edit.start == edit.end && edit.start ? edit.start - 1 : edit.start;
  replacement = g_markup_escape_text (content + edit.start, new_end - content - edit.start);
  edit.replacement = replacement;

  context = g_markup_parse_context_new (&parser, G_MARKUP_TREAT_CDATA_AS_TEXT, &edit, NULL);
  if (! g_markup_parse_context_parse (context, "<nc-root>", -1, NULL) ||
      ! g_markup_parse_context_parse (context, markup, -1, NULL) ||
      ! g_markup_parse_context_parse (context, "</nc-root>", -1, NULL) ||
      ! g_markup_parse_context_end_parse (context, NULL) ||
      ! pango_parse_markup (out->str, -1, 0, NULL, &result, NULL, NULL) ||
      strcmp (result, content))
    return NULL;
  return g_string_free (g_steal_pointer (&out), FALSE);
}

gboolean
text_draft_changed (GimpLayer *layer, GimpText *draft)
{
  GimpText *text = gimp_text_layer_get_text (GIMP_TEXT_LAYER (layer));
  gdouble before[4], after[4];

  gegl_color_get_pixel (text->color, babl_format ("RGBA double"), before);
  gegl_color_get_pixel (draft->color, babl_format ("RGBA double"), after);
  return g_strcmp0 (text->markup, draft->markup) || g_strcmp0 (text->text, draft->text) ||
         text->font != draft->font || text->font_size != draft->font_size ||
         text->line_spacing != draft->line_spacing || text->letter_spacing != draft->letter_spacing ||
         text->justify != draft->justify || text->box_mode != draft->box_mode ||
         text->box_width != draft->box_width || text->box_height != draft->box_height ||
         memcmp (before, after, sizeof (before)) != 0;
}

gboolean
apply_text_draft (Request *r, GimpLayer *layer, GimpText *draft)
{
  GimpImage     *image = r->doc->image;
  Gimp          *gimp = image->gimp;
  GimpLayerMask *mask = gimp_layer_get_mask (layer);
  gboolean       apply = FALSE, show = FALSE, edit = FALSE;

  track_title_rotation (gimp_text_layer_get_text (GIMP_TEXT_LAYER (layer)), layer);
  /* Re-rendering text resizes an attached mask, including during history
   * replay. A later shrink can therefore discard the very pixels needed
   * to undo a previous edit. Keep the original on the undo stack and
   * reattach a resized copy only when the text bounds change. */
  if (mask)
    {
      apply = gimp_layer_get_apply_mask (layer);
      show = gimp_layer_get_show_mask (layer);
      edit = gimp_layer_get_edit_mask (layer);
      if (! gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_TEXT, "Edit text"))
        {
          return fail (r, "FAILED", "Cannot protect the text layer mask", "layerId");
        }
      g_object_ref (mask);
      gimp_layer_apply_mask (layer, GIMP_MASK_DISCARD, TRUE);
    }

  gimp_text_layer_set (GIMP_TEXT_LAYER (layer), "Edit text",
                       "text", draft->text, "markup", draft->markup,
                       "font", draft->font, "font-size", draft->font_size,
                       "color", draft->color, "line-spacing", draft->line_spacing,
                       "letter-spacing", draft->letter_spacing, "justify", draft->justify,
                       "box-mode", draft->box_mode, "box-width", draft->box_width,
                       "box-height", draft->box_height, "box-unit", gimp_unit_pixel (),
                       NULL);
  if (mask)
    {
      gint           width = gimp_item_get_width (GIMP_ITEM (layer));
      gint           height = gimp_item_get_height (GIMP_ITEM (layer));
      GimpLayerMask *original = mask;
      GError        *error = NULL;

      if (width != gimp_item_get_width (GIMP_ITEM (mask)) ||
          height != gimp_item_get_height (GIMP_ITEM (mask)))
        {
          GimpItem *copy = gimp_item_duplicate (GIMP_ITEM (mask), GIMP_TYPE_LAYER_MASK);

          gimp_item_resize (copy, gimp_get_user_context (gimp), GIMP_FILL_TRANSPARENT,
                            width, height, 0, 0);
          mask = GIMP_LAYER_MASK (copy);
        }
      if (! gimp_layer_add_mask (layer, mask, edit, TRUE, &error))
        {
          if (mask != original)
            g_object_unref (mask);
          g_object_unref (original);
          gimp_image_undo_group_end (image);
          if (! gimp_image_get_undo_group_count (image)) replay_history_step (image, FALSE);
          return native_error (r, error, "layerId");
        }
      g_object_unref (original);
      if (! apply)
        gimp_layer_set_apply_mask (layer, FALSE, TRUE);
      if (show)
        gimp_layer_set_show_mask (layer, TRUE, TRUE);
      gimp_image_undo_group_end (image);
    }
  return TRUE;
}

/* Batch replacement uses the same parser as ordinary edits. A preflight
 * stops before installing hooks, detaching a mask or starting an undo group. */
static gboolean
change_text_internal (Request    *r,
                      GimpLayer  *layer,
                      JsonObject *args,
                      GimpText   *draft)
{
  GimpImage   *image = r->doc->image;
  Gimp        *gimp = image->gimp;
  const gchar *content = get_string (args, "content");
  const gchar *name = get_string (args, "name");
  const gchar *family = get_string (args, "font");
  const gchar *hex = get_string (args, "colorHex");
  const gchar *justify_str = get_string (args, "justify");
  const gchar *box_mode_str = get_string (args, "boxMode");
  const gchar *anchor_x = optional_string (args, "anchorX", "left");
  const gchar *anchor_y = optional_string (args, "anchorY", "top");
  GimpText    *text = NULL;
  GimpFont    *font = NULL;
  GeglColor   *color;
  gdouble      size = 48.0;
  gdouble      line_spacing = 0.0;
  gdouble      letter_spacing = 0.0;
  gdouble      box_width = 0.0;
  gdouble      box_height = 0.0;
  gdouble      rotation = 0.0;
  gint         justify = GIMP_TEXT_JUSTIFY_LEFT;
  gint         box_mode = GIMP_TEXT_BOX_DYNAMIC;
  gboolean     clear_markup = TRUE;
  g_autofree gchar *markup = NULL;
  g_autofree gchar *existing_plain = NULL;
  gboolean     has_typo_arg = FALSE;
  gint         x = 40, y = 40;
  GimpLayer   *parent_group = NULL;
  gint         insert_pos = 0;

  if (layer)
    {
      if (! gimp_item_is_text_layer (GIMP_ITEM (layer)) ||
          ! (text = gimp_text_layer_get_text (GIMP_TEXT_LAYER (layer))))
        return fail (r, "INVALID_TARGET", "Expected an editable text layer", "layerId");
      if (gimp_item_is_content_locked (GIMP_ITEM (layer), NULL))
        return fail (r, "TARGET_LOCKED", "Layer content is locked", "layerId");
      if (draft) text = draft;
      size = text->font_size;
      line_spacing = text->line_spacing;
      letter_spacing = text->letter_spacing;
      justify = text->justify;
      box_mode = text->box_mode;
      box_width = text->box_width;
      box_height = text->box_height;
    }
  else
    {
      if (json_object_has_member (args, "name") && ! valid_name (name))
        return invalid (r, "name");
      if (! optional_offset (args, "x", &x))
        return invalid (r, "x");
      if (! optional_offset (args, "y", &y))
        return invalid (r, "y");
      if (! anchor_x || (! str_eq (anchor_x, "left") && ! str_eq (anchor_x, "center") && ! str_eq (anchor_x, "right")))
        return invalid (r, "anchorX");
      if (! anchor_y || (! str_eq (anchor_y, "top") && ! str_eq (anchor_y, "middle") &&
                         ! str_eq (anchor_y, "bottom") && ! str_eq (anchor_y, "baseline")))
        return invalid (r, "anchorY");
      if (json_object_has_member (args, "rotation") &&
          (! get_number (args, "rotation", &rotation) || rotation < -360.0 || rotation > 360.0))
        return invalid (r, "rotation");
      if ((json_object_has_member (args, "parentId") || json_object_has_member (args, "position")) &&
          ! layer_destination (r, NULL, &parent_group, &insert_pos))
        return FALSE;
    }
  if ((! layer || json_object_has_member (args, "content")) &&
      (! content || ! *content || strlen (content) > 8192 || ! g_utf8_validate (content, -1, NULL)))
    return invalid (r, "content");
  if (json_object_has_member (args, "fontSize") &&
      (! get_number (args, "fontSize", &size) || size < 4.0 || size > 1000.0))
    return invalid (r, "fontSize");
  if (json_object_has_member (args, "font") && ! valid_name (family))
    return invalid (r, "font");
  if (json_object_has_member (args, "colorHex") && ! valid_hex (hex))
    return invalid (r, "colorHex");
  if (json_object_has_member (args, "lineSpacing"))
    {
      if (! get_number (args, "lineSpacing", &line_spacing) ||
          line_spacing < -500.0 || line_spacing > 500.0)
        return invalid (r, "lineSpacing");
      has_typo_arg = TRUE;
    }
  if (json_object_has_member (args, "letterSpacing"))
    {
      if (! get_number (args, "letterSpacing", &letter_spacing) ||
          letter_spacing < -200.0 || letter_spacing > 500.0)
        return invalid (r, "letterSpacing");
      has_typo_arg = TRUE;
    }
  if (json_object_has_member (args, "justify"))
    {
      if (! enum_by_nick (GIMP_TYPE_TEXT_JUSTIFICATION, justify_str, &justify))
        return invalid (r, "justify");
      has_typo_arg = TRUE;
    }
  if (json_object_has_member (args, "boxMode"))
    {
      if (! enum_by_nick (GIMP_TYPE_TEXT_BOX_MODE, box_mode_str, &box_mode))
        return invalid (r, "boxMode");
      has_typo_arg = TRUE;
    }
  if (json_object_has_member (args, "boxWidth"))
    {
      if (! get_number (args, "boxWidth", &box_width) || box_width < 0.0 || box_width > GIMP_MAX_IMAGE_SIZE)
        return invalid (r, "boxWidth");
      if (box_width > 0.0 && ! json_object_has_member (args, "boxMode"))
        {
          box_mode = GIMP_TEXT_BOX_FIXED;
          if (! json_object_has_member (args, "boxHeight") && box_height <= 0.0)
            box_height = MAX (size * 8.0, (gdouble) gimp_image_get_height (image));
        }
      has_typo_arg = TRUE;
    }
  if (json_object_has_member (args, "boxHeight"))
    {
      if (! get_number (args, "boxHeight", &box_height) || box_height < 0.0 || box_height > GIMP_MAX_IMAGE_SIZE)
        return invalid (r, "boxHeight");
      has_typo_arg = TRUE;
    }
  if (box_mode == GIMP_TEXT_BOX_FIXED)
    {
      box_width = MAX (20.0, box_width);
      box_height = MAX (20.0, box_height);
    }
  if (json_object_has_member (args, "clearMarkup") &&
      ! get_bool (args, "clearMarkup", &clear_markup))
    return invalid (r, "clearMarkup");
  if (json_object_has_member (args, "styleRuns"))
    {
      JsonNode *runs=json_object_get_member (args,"styleRuns");

      if (! content && text)
        {
          if (text->markup && ! pango_parse_markup (text->markup, -1, 0, NULL,
                                                    &existing_plain, NULL, NULL))
            return invalid (r, "styleRuns");
          content = existing_plain ? existing_plain : text->text;
        }
      markup=inline_markup (runs,content);
      if (! markup) return invalid (r,"styleRuns");
      if (! json_array_get_length (json_node_get_array (runs))) g_clear_pointer (&markup,g_free);
    }
  else if (text && text->markup && ! clear_markup)
    {
      markup = reflow_markup (text->markup, content);
      if (! markup) return invalid (r, "content");
    }
  if (layer && ! content && ! family && ! hex && ! json_object_has_member (args, "fontSize") &&
      ! json_object_has_member (args, "clearMarkup") && ! has_typo_arg)
    return invalid (r, "arguments");

  if (family)
    {
      GimpContainer *fonts = gimp_data_factory_get_container (gimp->font_factory);

      font = GIMP_FONT (gimp_container_get_child_by_name (fonts, family));
    }
  else if (text)
    font = text->font;
  if (! font)
    font = gimp_context_get_font (gimp_get_user_context (gimp));
  if (! font)
    return fail (r, "FAILED", "No default font available", "font");

  color = text && ! hex ? g_object_ref (text->color) : gegl_color_new (hex ? hex : "#ffffff");
  if (layer)
    {
      gboolean single = ! draft;
      gboolean ok = TRUE;
      g_autofree gchar *plain = NULL;

      if (! content && ! markup)
        {
          if (text->markup)
            plain = gimp_markup_extract_text (text->markup);
          content = plain ? plain : text->text;
        }
      if (single)
        draft = g_object_new (GIMP_TYPE_TEXT, "gimp", gimp, NULL);
      g_object_set (draft,
                    "text", markup ? NULL : content, "markup", markup,
                    "font", font, "font-size", size, "color", color,
                    "line-spacing", line_spacing, "letter-spacing", letter_spacing,
                    "justify", justify, "box-mode", box_mode,
                    "box-width", box_width, "box-height", box_height,
                    NULL);
      g_object_unref (color);
      if (single)
        {
          if (text_draft_changed (layer, draft))
            {
              ok = apply_text_draft (r, layer, draft);
              if (ok) r->doc->revision++;
            }
          g_object_unref (draft);
        }
      return ok;
    }
  else
    {
      text = g_object_new (GIMP_TYPE_TEXT, "gimp", gimp, "text", content,
                           "font", font, "font-size", size, "font-size-unit", gimp_unit_pixel (),
                           "color", color,
                           "line-spacing", line_spacing,
                           "letter-spacing", letter_spacing,
                           "justify", (GimpTextJustification) justify,
                           "box-mode", (GimpTextBoxMode) box_mode,
                           "box-width", box_width,
                           "box-height", box_height,
                           "box-unit", gimp_unit_pixel (),
                           NULL);
      if (markup) g_object_set (text,"markup",markup,NULL);
      if (fabs (rotation) >= 0.01)
        {
          gdouble rad = rotation * G_PI / 180.0;
          GimpMatrix2 m = { { { cos (rad), -sin (rad) }, { sin (rad), cos (rad) } } };

          g_object_set (text, "transformation", &m, NULL);
        }
      layer = gimp_text_layer_new (image, text);
      g_object_unref (text);
      if (layer)
        {
          GimpItem *item = GIMP_ITEM (layer);
          gint      ox, oy;

          if (name)
            {
              gimp_rasterizable_set_auto_rename (GIMP_RASTERIZABLE (layer), FALSE);
              gimp_object_set_name (GIMP_OBJECT (layer), name);
            }
          gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Add text");
          if (gimp_image_add_layer (image, layer, parent_group, insert_pos, TRUE))
            {
              gint lw = gimp_item_get_width (item);
              gint lh = gimp_item_get_height (item);
              gint tx = x;
              gint ty = y;

              if (str_eq (anchor_x, "center"))
                tx = x - lw / 2;
              else if (str_eq (anchor_x, "right"))
                tx = x - lw;

              if (str_eq (anchor_y, "middle"))
                ty = y - lh / 2;
              else if (str_eq (anchor_y, "bottom"))
                ty = y - lh;
              else if (str_eq (anchor_y, "baseline"))
                ty = y - (gint) llround (size * 0.82);

              gimp_item_get_offset (item, &ox, &oy);
              if (tx != ox || ty != oy)
                gimp_item_translate (item, tx - ox, ty - oy, TRUE);

              if (fabs (rotation) >= 0.01)
                {
                  render_rotated_title (gimp_text_layer_get_text (GIMP_TEXT_LAYER (layer)),
                                        GIMP_TEXT_LAYER (layer), TRUE);
                }
              set_id (r->data, "layerId", "layer", gimp_item_get_id (item));
            }
          else
            g_clear_object (&layer);
          gimp_image_undo_group_end (image);
        }
    }
  g_object_unref (color);
  if (! layer)
    return fail (r, "FAILED", "Cannot create text layer", "content");
  r->doc->revision++;
  return TRUE;
}

gboolean
change_text (Request   *r,
             GimpLayer *layer)
{
  return change_text_internal (r, layer, r->args, NULL);
}

gboolean
stage_text_change (Request *r, GimpLayer *layer, JsonObject *args, GimpText *draft)
{
  g_return_val_if_fail (layer && draft, FALSE);
  return change_text_internal (r, layer, args, draft);
}

static GimpLayerClass            *text_class;
static GimpRasterizableInterface *iface;

void
nc_text_install_hooks (void)
{
  text_class = g_type_class_ref (GIMP_TYPE_TEXT_LAYER);
  iface = g_type_interface_peek (text_class, GIMP_TYPE_RASTERIZABLE);

  /* GIMP 3.2.8 bypasses the text "changed" signal on conversion and
   * rasterization undo. Install both handlers before the worker opens
   * any documents and restore the class when it stops serving them. */
  native_text_rasterize = iface->set_rasterized;
  iface->set_rasterized = restore_rotated_text;
  native_text_convert = text_class->convert_type;
  text_class->convert_type = convert_text_pixels;
}

void
nc_text_restore_hooks (void)
{
  iface->set_rasterized = native_text_rasterize;
  text_class->convert_type = native_text_convert;
  g_type_class_unref (text_class);
}
