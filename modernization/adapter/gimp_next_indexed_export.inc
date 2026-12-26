/* SPDX-License-Identifier: GPL-3.0-or-later */
/* The preview is downsampled AFTER indexing. Size and palette match the
 * exported PNG even when the document has more pixels than the preview. */
static gboolean
web_preview (Request *r, const gchar *key, GdkPixbuf *pixels)
{
  gint w = gdk_pixbuf_get_width (pixels), h = gdk_pixbuf_get_height (pixels);
  gdouble scale = MIN (1.0, 480.0 / MAX (w, h));
  g_autoptr (GdkPixbuf) small = gdk_pixbuf_scale_simple (pixels, MAX (1, round (w * scale)),
                                                        MAX (1, round (h * scale)), GDK_INTERP_BILINEAR);
  return small && set_preview_png (r, key, small);
}

static gint
nearest_entry (const guchar *rgb, const guchar *table, gint count)
{
  gint best = 0, distance = G_MAXINT;

  for (gint i = 0; i < count; i++)
    {
      gint dr = rgb[0] - table[i*3], dg = rgb[1] - table[i*3+1], db = rgb[2] - table[i*3+2];
      gint d = dr*dr + dg*dg + db*db;
      if (d < distance)
        {
          best = i;
          distance = d;
          if (! d) break;
        }
    }
  return best;
}

static gboolean
export_png8 (Request *r, gboolean estimate)
{
  GimpImage *image = r->doc->image;
  gint width = gimp_image_get_width (image), height = gimp_image_get_height (image);
  gsize n = (gsize) width * height;
  JsonObject *args = r->args;
  const gchar *path = get_string (args, "destPath");
  const gchar *matte = optional_string (args, "matteHex", "#ffffff");
  gboolean indexed = gimp_image_get_base_type (image) == GIMP_INDEXED;
  const gchar *palette = optional_string (args, "palette", indexed ? "document" : "adaptive");
  const gchar *dither = optional_string (args, "dither", "none");
  gboolean keep = str_eq (palette, "document");
  gboolean transparent = TRUE, alpha = FALSE, preview = FALSE, has_alpha = FALSE, opaque = FALSE;
  gint64 limit = 256, depth = 8;
  gint count = 0, clear = -1;
  gdouble xres, yres;
  guchar table[768] = { 0 }, bg[3], *rgba;
  gboolean used[256] = { FALSE };
  g_autoptr (GdkPixbuf) pixels = NULL;
  g_autoptr (GimpImage) sample = NULL;
  g_autofree guchar *rgb = NULL, *indices = NULL;
  g_autofree guint32 *cache = NULL;
  g_autoptr (GBytes) encoded = NULL;
  GimpConvertDitherType method;
  GError *error = NULL;

  if (! estimate && (! path || ! g_path_is_absolute (path) || ! str_eq (gimp_next_raster_format (path), "png")))
    return invalid (r, "destPath");
  if (! valid_hex (matte)) return invalid (r, "matteHex");
  if ((keep && ! indexed) || (! keep && ! str_eq (palette, "adaptive"))) return invalid (r, "palette");
  if (json_object_has_member (args, "bitDepth") && (! get_int (args, "bitDepth", &depth) || depth != 8))
    return invalid (r, "bitDepth");
  if (json_object_has_member (args, "maxColors") &&
      (! get_int (args, "maxColors", &limit) || limit < 2 || limit > 256))
    return invalid (r, "maxColors");
  if (json_object_has_member (args, "transparent") && ! get_bool (args, "transparent", &transparent))
    return invalid (r, "transparent");
  if (json_object_has_member (args, "ditherAlpha") && ! get_bool (args, "ditherAlpha", &alpha))
    return invalid (r, "ditherAlpha");
  if (json_object_has_member (args, "preview") && ! get_bool (args, "preview", &preview))
    return invalid (r, "preview");
  if (str_eq (dither, "none")) method = GIMP_CONVERT_DITHER_NONE;
  else if (str_eq (dither, "fs")) method = GIMP_CONVERT_DITHER_FS;
  else if (str_eq (dither, "fs-low-bleed")) method = GIMP_CONVERT_DITHER_FS_LOWBLEED;
  else if (str_eq (dither, "pattern")) method = GIMP_CONVERT_DITHER_FIXED;
  else return invalid (r, "dither");

  if (n > 64 * 1024 * 1024)
    return fail (r, "INVALID_ARGUMENT", "PNG-8 supports up to 64 megapixels", "format");
  pixels = gdk_pixbuf_new (GDK_COLORSPACE_RGB, TRUE, 8, width, height);
  rgba = gdk_pixbuf_get_pixels (pixels);
  gimp_next_projection_read_rgba8 (image, GEGL_RECTANGLE (0, 0, width, height), rgba, width * 4);
  if (estimate && preview && ! web_preview (r, "original", pixels)) return FALSE;
  for (gint c = 0; c < 3; c++)
    bg[c] = g_ascii_xdigit_value (matte[1+2*c]) * 16 + g_ascii_xdigit_value (matte[2+2*c]);
  for (gsize i = 0; i < n; i++)
    {
      guchar *p = rgba + 4*i;
      if (! transparent)
        {
          for (gint c = 0; c < 3; c++)
            p[c] = (p[c] * p[3] + bg[c] * (255 - p[3]) + 127) / 255;
          p[3] = 255;
        }
      else
        p[3] = p[3] >= (alpha ? DM_ORIGINAL[(i % width) & DM_WIDTHMASK][(i / width) & DM_HEIGHTMASK] : 128) ? 255 : 0;
      if (p[3]) opaque = TRUE;
      else has_alpha = TRUE;
    }

  if (! keep && opaque)
    {
      GimpLayer *layer;
      sample = gimp_next_create_image (r->worker->session, width, height, GIMP_PRECISION_U8_NON_LINEAR,
                                       72, 72, "transparent");
      if (! sample) return fail (r, "FAILED", "Cannot prepare PNG-8", "format");
      gimp_image_undo_disable (sample);
      layer = gimp_image_get_selected_layers (sample)->data;
      gegl_buffer_set (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)), NULL, 0,
                       babl_format ("R'G'B'A u8"), rgba, width*4);
      if (! gimp_image_convert_indexed (sample, GIMP_CONVERT_PALETTE_GENERATE,
                                         (gint) limit - (has_alpha ? 1 : 0), TRUE, method,
                                         FALSE, FALSE, NULL, NULL, &error))
        return native_error (r, error, "palette");
      gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)), NULL, 1.0,
                       babl_format ("R'G'B'A u8"), rgba, width*4, GEGL_ABYSS_NONE);
    }
  if (keep || sample)
    {
      rgb = gimp_palette_get_colormap (gimp_image_get_colormap_palette (keep ? image : sample),
                                       babl_format ("R'G'B' u8"), &count);
      if (! rgb || count < 1 || count > 256) return invalid (r, "palette");
      memcpy (table, rgb, count * 3);
    }
  /* A merged projection can include colors between table entries. Cache
   * repeated colors without allocating a hash entry per source pixel. */
  indices = g_malloc (n);
  cache = g_new0 (guint32, 65536);
  for (gsize i = 0; i < n; i++)
    {
      guchar *p = rgba + 4*i;
      guint32 key = (p[0] << 16) | (p[1] << 8) | p[2];
      guint32 *entry = &cache[(key * 2654435761u) >> 16];
      if (! p[3]) continue;
      if (! *entry || (*entry >> 8) != key)
        *entry = (key << 8) | nearest_entry (p, table, count);
      indices[i] = *entry & 255;
      used[indices[i]] = TRUE;
      memcpy (p, table + indices[i] * 3, 3);
    }
  if (has_alpha)
    {
      if (count < 256) clear = count++;
      else
        for (gint i = 255; i >= 0; i--)
          if (! used[i]) { clear = i; break; }
      if (clear < 0)
        return fail (r, "INVALID_ARGUMENT", "All 256 colors are in use. Choose Adaptive to reserve transparency.", "palette");
      for (gsize i = 0; i < n; i++)
        if (! rgba[4*i+3]) indices[i] = clear;
    }

  gimp_image_get_resolution (image, &xres, &yres);
  encoded = gimp_next_encode_png8 (indices, width, height, table, count, clear, xres, yres);
  if (! encoded) return fail (r, "FAILED", "Could not encode PNG-8", "format");
  if (estimate && preview && ! web_preview (r, "indexed", pixels)) return FALSE;
  if (! estimate)
    {
      if (! gimp_next_write_png8 (image, path, encoded, &error)) return native_error (r, error, "destPath");
      json_object_set_string_member (r->data, "destPath", path);
    }
  json_object_set_string_member (r->data, "format", "png8");
  json_object_set_int_member (r->data, "width", width);
  json_object_set_int_member (r->data, "height", height);
  json_object_set_int_member (r->data, "bytes", g_bytes_get_size (encoded));
  json_object_set_int_member (r->data, "colors", count);
  json_object_set_boolean_member (r->data, "hasAlpha", has_alpha);
  json_object_set_double_member (r->data, "resolutionX", xres);
  json_object_set_double_member (r->data, "resolutionY", yres);
  return TRUE;
}
