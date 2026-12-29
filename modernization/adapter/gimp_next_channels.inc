/* Selection storage lives in the image's native channel tree. The canvas
 * overlay is only a tile read option, never an item in the projection. */
static JsonArray *
snapshot_channels (GimpImage *image)
{
  GimpContainer *channels = gimp_image_get_channels (image);
  JsonArray     *result = json_array_new ();

  for (gint i = 0; i < gimp_container_get_n_children (channels); i++)
    {
      GimpItem    *item = GIMP_ITEM (gimp_container_get_child_by_index (channels, i));
      const gchar *name = gimp_object_get_name (item);
      JsonObject  *entry;

      if (str_eq (name, GIMP_IMAGE_QUICK_MASK_NAME))
        continue;
      entry = json_object_new ();
      set_id (entry, "id", "channel", gimp_item_get_id (item));
      json_object_set_string_member (entry, "name", name);
      json_object_set_boolean_member (entry, "visible", gimp_item_get_visible (item));
      json_object_set_boolean_member (entry, "locked", gimp_item_is_content_locked (item, NULL));
      {
        JsonObject *plate=snapshot_parasite_json (item,NC_PLATE);
        if (plate) json_object_set_object_member (entry,"plate",plate);
      }
      json_array_add_object_element (result, entry);
    }
  return result;
}

GimpChannel *
find_alpha_channel (GimpImage   *image,
                    const gchar *value,
                    gboolean     allow_selection)
{
  gint      id = parse_id (value, "channel-");
  GimpItem *item = id ? gimp_item_get_by_id (image->gimp, id) : NULL;

  if (allow_selection && str_eq (value, "selection"))
    return gimp_image_get_mask (image);
  if (! item || ! GIMP_IS_CHANNEL (item) ||
      ! gimp_container_have (gimp_image_get_channels (image), GIMP_OBJECT (item)) ||
      str_eq (gimp_object_get_name (item), GIMP_IMAGE_QUICK_MASK_NAME))
    return NULL;
  return GIMP_CHANNEL (item);
}

static GimpChannel *
copy_alpha_channel (GimpImage   *image,
                    GimpChannel *source,
                    const gchar *name)
{
  GimpChannel *copy = gimp_channel_new (image, gimp_image_get_width (image),
                                       gimp_image_get_height (image), name, NULL);

  /* Combine keeps coverage values unchanged between Y and Y' u8 buffers. */
  gimp_channel_combine_buffer (copy, gimp_drawable_get_buffer (GIMP_DRAWABLE (source)),
                               GIMP_CHANNEL_OP_REPLACE, 0, 0);
  return copy;
}

/* Alpha values represent coverage even in a non-linear U8 image. */
static void
invert_alpha_channel (GimpChannel *channel,
                      gboolean     undo)
{
  GimpDrawable *drawable = GIMP_DRAWABLE (channel);
  GeglBuffer   *buffer = gimp_drawable_get_buffer (drawable);

  if (undo)
    gimp_channel_push_undo (channel, "Invert Alpha Channel");
  gegl_buffer_set_format (buffer, gimp_image_get_mask_format (gimp_item_get_image (GIMP_ITEM (channel))));
  gimp_channel_invert (channel, FALSE);
  gegl_buffer_set_format (buffer, NULL);
}

/* The cached full flag may be unknown after undo. In that case bounds
 * alone cannot distinguish Select All from a mask with holes. */
static gboolean
selection_is_all (GimpChannel *channel)
{
  GeglBuffer         *buffer;
  GeglBufferIterator *iter;

  if (gimp_channel_is_full (channel))
    return TRUE;
  if (gimp_channel_is_empty (channel))
    return FALSE;
  buffer = gimp_drawable_get_buffer (GIMP_DRAWABLE (channel));
  iter = gegl_buffer_iterator_new (buffer, NULL, 0, babl_format ("Y double"),
                                   GEGL_ACCESS_READ, GEGL_ABYSS_NONE, 1);
  while (gegl_buffer_iterator_next (iter))
    {
      const gdouble *pixels = iter->items[0].data;
      for (gint i = 0; i < iter->length; i++)
        if (pixels[i] != 1.0)
          {
            gegl_buffer_iterator_stop (iter);
            return FALSE;
          }
    }
  return TRUE;
}

static gboolean
same_coverage (GimpChannel *channel, GeglBuffer *source)
{
  return gimp_next_same_pixels (gimp_drawable_get_buffer (GIMP_DRAWABLE (channel)), source, NULL);
}

static gboolean
selection_channel_command (Request *r)
{
  GimpImage   *image = r->doc->image;
  GimpChannel *selection = gimp_image_get_mask (image);
  GimpChannel *channel = NULL;
  gboolean     import = str_eq (r->command, "channel.fromPng");
  gboolean     save = str_eq (r->command, "select.save");
  gboolean     load = str_eq (r->command, "select.load");
  const gchar *action = get_string (r->args, "action");
  const gchar *name = get_string (r->args, "name");
  gboolean     create = import || save ? ! json_object_has_member (r->args, "channelId") :
                               ! load && str_eq (action, "create");
  gboolean     duplicate = ! import && ! save && ! load && str_eq (action, "duplicate");
  gint         op = GIMP_CHANNEL_OP_REPLACE;
  gboolean     invert = FALSE;
  GError      *error = NULL;

  const gchar *ink = import ? get_string (r->args,"spotColor") : NULL;
  const gchar *process = import ? get_string (r->args, "processMode") : NULL;
  const gchar *plate_set = import ? get_string (r->args, "plateSet") : NULL;
  gint64 plate_index = 0, solidity = 100;
  if (process && (ink || (! str_eq (process, "cmyk") && ! str_eq (process, "lab")) ||
                  ! plate_set || ! g_uuid_string_is_valid (plate_set) ||
                  ! get_int (r->args, "plateIndex", &plate_index) ||
                  plate_index < 0 || plate_index > (str_eq (process, "cmyk") ? 4 : 3)))
    return invalid (r,"processMode");
  if (ink && (! valid_hex (ink) ||
              (json_object_has_member (r->args,"solidity") && (! get_int (r->args,"solidity",&solidity) || solidity < 0 || solidity > 100))))
    return invalid (r,"spotColor");
  if (import && ! create)
    return invalid (r, "channelId");
  if (! create)
    {
      channel = find_alpha_channel (image, get_string (r->args, "channelId"), FALSE);
      if (! channel)
        return fail (r, "INVALID_TARGET", "Alpha channel no longer exists", "channelId");
      if (! load && ! duplicate && gimp_item_is_content_locked (GIMP_ITEM (channel), NULL))
        return fail (r, "LOCKED", "Alpha channel is locked", "channelId");
    }
  if (create || (! save && ! load && str_eq (action, "rename")))
    {
      GimpChannel *other;
      if (! valid_name (name) || str_eq (name, GIMP_IMAGE_QUICK_MASK_NAME))
        return invalid (r, "name");
      other = gimp_image_get_channel_by_name (image, name);
      if (other && other != channel)
        return fail (r, "INVALID_ARGUMENT", "Channel name is already in use", "name");
    }
  if ((save || load) &&
      (! enum_by_nick (GIMP_TYPE_CHANNEL_OPS, optional_string (r->args, "operation", "replace"), &op) ||
       (create && op != GIMP_CHANNEL_OP_REPLACE)))
    return invalid (r, "operation");
  if (load && json_object_has_member (r->args, "invert") && ! get_bool (r->args, "invert", &invert))
    return invalid (r, "invert");
  if (save && gimp_channel_is_empty (selection))
    return fail (r, "NO_SELECTION", "Select an area before saving a selection", "selection");

  if (create || duplicate)
    {
      if (import)
        {
          const gchar *path = get_string (r->args, "path");
          GeglRectangle bounds = { 0, 0, gimp_image_get_width (image), gimp_image_get_height (image) };
          g_autoptr (GeglBuffer) source = NULL;
          g_autofree guint16 *row = NULL;
          GeglBuffer *buffer;
          const Babl *format;

          if (! path || ! g_path_is_absolute (path))
            return invalid (r, "path");
          source = gimp_next_load_patch_png (path, &bounds, &error);
          if (! source)
            return native_error (r, error, "path");
          channel = gimp_channel_new (image, bounds.width, bounds.height, name, NULL);
          buffer = gimp_drawable_get_buffer (GIMP_DRAWABLE (channel));
          format = gimp_babl_format_change_component_type (gegl_buffer_get_format (buffer),
                                                            GIMP_COMPONENT_TYPE_U16);
          /* PNG samples already encode coverage. Never gamma-correct them. */
          row = g_new (guint16, bounds.width);
          for (gint y = 0; y < bounds.height; y++)
            {
              GeglRectangle line = { 0, y, bounds.width, 1 };
              gegl_buffer_get (source, &line, 1.0, babl_format ("Y' u16"), row,
                               GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
              gegl_buffer_set (buffer, &line, 0, format, row, GEGL_AUTO_ROWSTRIDE);
            }
        }
      else if (duplicate)
        {
          g_autofree gchar *copy_name = g_strdup_printf ("%s copy", gimp_object_get_name (channel));
          channel = copy_alpha_channel (image, channel, copy_name);
        }
      else if (save)
        channel = copy_alpha_channel (image, selection, name);
      else
        {
          channel = gimp_channel_new (image, gimp_image_get_width (image),
                                      gimp_image_get_height (image), name, NULL);
          gimp_channel_clear (channel, NULL, FALSE);
        }
      if (process)
        {
          g_autoptr (JsonObject) meta = json_object_new ();
          GimpColorProfile *sim = gimp_image_get_simulation_profile (image);
          json_object_set_string_member (meta, "mode", process);
          json_object_set_string_member (meta, "setId", plate_set);
          json_object_set_int_member (meta, "index", plate_index);
          if (str_eq (process, "cmyk") && sim && gimp_color_profile_is_cmyk (sim))
            json_object_set_string_member (meta, "profile", gimp_color_profile_get_label (sim));
          attach_parasite_json (GIMP_ITEM (channel), NC_PLATE, meta, FALSE);
        }
      if (ink)
        {
          g_autoptr (JsonObject) meta = json_object_new ();
          GeglColor *color = gegl_color_new (ink);
          gimp_channel_set_color (channel,color,FALSE);
          g_object_unref (color);
          gimp_channel_set_show_masked (channel,FALSE);
          json_object_set_string_member (meta,"mode","spot");
          json_object_set_string_member (meta,"colorHex",ink);
          json_object_set_int_member (meta,"solidity",solidity);
          attach_parasite_json (GIMP_ITEM (channel),NC_PLATE,meta,FALSE);
        }
      gimp_item_set_visible (GIMP_ITEM (channel), FALSE, FALSE);
      if (! gimp_image_add_channel (image, channel, NULL, 0, TRUE))
        {
          g_object_unref (channel);
          return fail (r, "INVALID_TARGET", "Could not add alpha channel", "name");
        }
      gimp_image_unset_selected_channels (image);
    }
  else if (load || save)
    {
      GimpChannel *source = load ? channel : selection;
      if (invert)
        {
          source = copy_alpha_channel (image, channel, "Inverted selection");
          g_object_ref_sink (source);
          invert_alpha_channel (source, FALSE);
        }
      if (op == GIMP_CHANNEL_OP_REPLACE &&
          same_coverage (load ? selection : channel, gimp_drawable_get_buffer (GIMP_DRAWABLE (source))))
        {
          if (invert)
            g_object_unref (source);
          set_id (r->data, "channelId", "channel", gimp_item_get_id (GIMP_ITEM (channel)));
          return TRUE;
        }
      gimp_channel_select_channel (load ? selection : channel,
                                   load ? "Load Selection" : "Save Selection",
                                   source, 0, 0, op, FALSE, 0, 0);
      if (invert)
        g_object_unref (source);
    }
  else if (str_eq (action, "rename"))
    {
      if (str_eq (gimp_object_get_name (channel), name))
        {
          set_id (r->data, "channelId", "channel", gimp_item_get_id (GIMP_ITEM (channel)));
          return TRUE;
        }
      if (! gimp_item_rename (GIMP_ITEM (channel), name, &error))
        return native_error (r, error, "name");
    }
  else if (str_eq (action, "invert"))
    invert_alpha_channel (channel, TRUE);
  else if (str_eq (action, "delete"))
    {
      gimp_image_remove_channel (image, channel, TRUE, NULL);
      channel = NULL;
    }
  else
    return invalid (r, "action");

  if (channel)
    set_id (r->data, "channelId", "channel", gimp_item_get_id (GIMP_ITEM (channel)));
  r->doc->revision++;
  return TRUE;
}

static gboolean
render_mask_view (Request             *r,
                  JsonNode            *node,
                  const GeglRectangle *rect,
                  gdouble              scale,
                  gint                 depth)
{
  JsonObject *view;
  GimpChannel *channel;
  gboolean grayscale;
  gdouble opacity;
  gsize count = (gsize) rect->width * rect->height;
  g_autofree guint8 *mask = NULL;

  if (! JSON_NODE_HOLDS_OBJECT (node))
    return invalid (r, "maskView");
  view = json_node_get_object (node);
  channel = find_alpha_channel (r->doc->image, get_string (view, "channelId"), TRUE);
  if (! channel || ! get_bool (view, "grayscale", &grayscale) ||
      ! get_number (view, "opacity", &opacity) || opacity < 0 || opacity > 1)
    return invalid (r, "maskView");

  if (depth == 16)
    {
      g_autofree guint16 *coverage = g_new (guint16, count);
      guint16 *rgba = (guint16 *) r->pixels;

      if (! grayscale)
        return invalid (r, "maskView");
      gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (channel)), rect, scale,
                       gimp_babl_format_change_component_type (
                         gimp_drawable_get_format (GIMP_DRAWABLE (channel)), GIMP_COMPONENT_TYPE_U16),
                       coverage, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      for (gsize i = 0; i < count; i++)
        {
          rgba[4*i] = rgba[4*i+1] = rgba[4*i+2] = coverage[i];
          rgba[4*i+3] = 65535;
        }
      return TRUE;
    }
  if (! grayscale)
    read_display_rect (r, rect, scale);
  mask = g_malloc (count);
  gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (channel)), rect, scale,
                   gimp_babl_format_change_component_type (
                     gimp_drawable_get_format (GIMP_DRAWABLE (channel)), GIMP_COMPONENT_TYPE_U8),
                   mask, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
  for (gsize i = 0; i < count; i++)
    {
      guint8 *pixel = r->pixels + 4 * i;
      if (grayscale)
        {
          pixel[0] = pixel[1] = pixel[2] = mask[i];
          pixel[3] = 255;
        }
      else if (mask[i] != 255 && opacity > 0.0)
        {
          gdouble red = opacity * (255 - mask[i]);
          gdouble base = (1.0 - red / 255.0) * pixel[3];
          gdouble alpha = red + base;
          pixel[0] = (red * 255.0 + base * pixel[0]) / alpha + 0.5;
          pixel[1] = base * pixel[1] / alpha + 0.5;
          pixel[2] = base * pixel[2] / alpha + 0.5;
          pixel[3] = alpha + 0.5;
        }
    }
  return TRUE;
}
