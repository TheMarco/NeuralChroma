/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include <math.h>
#include <string.h>
#include <png.h>
#include "gimp_next_png8.h"

static void
append_png (png_structp png, png_bytep data, png_size_t length)
{
  GByteArray *out = png_get_io_ptr (png);

  if (length > G_MAXUINT - out->len)
    png_error (png, "PNG exceeds buffer capacity");
  g_byte_array_append (out, data, length);
}

GBytes *
gimp_next_encode_png8 (const guchar *indices, gint width, gint height,
                       const guchar *palette, gint count, gint transparent,
                       gdouble xres, gdouble yres)
{
  png_structp png = png_create_write_struct (PNG_LIBPNG_VER_STRING, NULL, NULL, NULL);
  png_infop   info = png ? png_create_info_struct (png) : NULL;
  png_color   colors[256];
  GByteArray *data = g_byte_array_new ();

  if (! info || setjmp (png_jmpbuf (png)))
    {
      png_destroy_write_struct (&png, &info);
      g_byte_array_unref (data);
      return NULL;
    }
  for (gint i = 0; i < count; i++)
    colors[i] = (png_color) { palette[i*3], palette[i*3+1], palette[i*3+2] };
  png_set_write_fn (png, data, append_png, NULL);
  png_set_IHDR (png, info, width, height, 8, PNG_COLOR_TYPE_PALETTE,
                PNG_INTERLACE_NONE, PNG_COMPRESSION_TYPE_DEFAULT, PNG_FILTER_TYPE_DEFAULT);
  png_set_sRGB (png, info, PNG_sRGB_INTENT_PERCEPTUAL);
  png_set_pHYs (png, info, round (xres / 0.0254), round (yres / 0.0254), PNG_RESOLUTION_METER);
  png_set_PLTE (png, info, colors, count);
  if (transparent >= 0)
    {
      guchar alpha[256];
      memset (alpha, 255, sizeof (alpha));
      alpha[transparent] = 0;
      png_set_tRNS (png, info, alpha, transparent + 1, NULL);
    }
  png_write_info (png, info);
  for (gint y = 0; y < height; y++)
    png_write_row (png, indices + (gsize) y * width);
  png_write_end (png, info);
  png_destroy_write_struct (&png, &info);
  return g_byte_array_free_to_bytes (data);
}
