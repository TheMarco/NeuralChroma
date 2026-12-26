/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
#include <glib.h>

/* One byte per pixel. The palette contains count RGB triples in sRGB. */
GBytes *gimp_next_encode_png8 (const guchar *indices, gint width, gint height,
                               const guchar *palette, gint count, gint transparent,
                               gdouble xres, gdouble yres);
