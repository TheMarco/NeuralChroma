/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once
#include <gegl.h>
#include <json-glib/json-glib.h>

gboolean   nc_web_rect   (gint width, gint height, JsonObject *o, GeglRectangle *bounds, gboolean clip);
JsonArray *nc_web_slices (gint width, gint height, JsonArray *list, gboolean clip);

#define NC_SLICES "nc-web-slices-v1"
void nc_scale_rect (GeglRectangle *bounds, gint sw, gint sh, gint w, gint h);
JsonArray *nc_web_merge (gint width, gint height, JsonArray *stored, JsonArray *submitted);
JsonArray *nc_web_transform (JsonArray *stored, gint width, gint height,
                             double xx, double xy, double yx, double yy,
                             double tx, double ty);
JsonArray *nc_web_retarget (JsonArray *stored, gint sw, gint sh, gint w, gint h,
                            const guint32 *map);
