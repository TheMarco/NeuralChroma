/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
#include <gegl.h>
#include <json-glib/json-glib.h>

gboolean   nc_web_rect   (gint width, gint height, JsonObject *o, GeglRectangle *bounds, gboolean clip);
JsonArray *nc_web_slices (gint width, gint height, JsonArray *list, gboolean clip);
