/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"
#include <string.h>
#include <math.h>
#include "gimp_next_slices.h"

#include "gimp_next_json.h"

/* Persistent geometry is signed. Only the visible intersection is exposed
 * to the dialog, and submitted coordinates must be completely in bounds. */
typedef enum { STORED, VISIBLE, SUBMITTED } SliceMode;

static gboolean
read_rect (gint width, gint height, JsonObject *o, GeglRectangle *bounds, SliceMode mode)
{
  gint64 x, y, w, h, q;
  const gchar *fmt = get_string (o,"format");
  if ((g_strcmp0 (fmt, "png") && g_strcmp0 (fmt, "jpeg") && g_strcmp0 (fmt, "webp")) ||
      ! get_int (o,"quality",&q) || q < 1 || q > 100 ||
      ! get_int (o,"x",&x) || x < G_MININT || x > G_MAXINT ||
      ! get_int (o,"y",&y) || y < G_MININT || y > G_MAXINT ||
      ! get_int (o,"width",&w) || w < 1 || w > G_MAXINT ||
      ! get_int (o,"height",&h) || h < 1 || h > G_MAXINT)
    return FALSE;
  if (mode == SUBMITTED && (x < 0 || y < 0 || x + w > width || y + h > height))
    return FALSE;
  if (mode == VISIBLE)
    {
      w = MIN (x + w, width) - MAX (x, 0);
      h = MIN (y + h, height) - MAX (y, 0);
      if (w <= 0 || h <= 0) return FALSE;
      x = MAX (x, 0);
      y = MAX (y, 0);
    }
  *bounds = (GeglRectangle) { x, y, w, h };
  return TRUE;
}

gboolean
nc_web_rect (gint width, gint height, JsonObject *o, GeglRectangle *bounds, gboolean clip)
{
  return read_rect (width, height, o, bounds, clip ? VISIBLE : SUBMITTED);
}

static void
set_rect (JsonObject *o, GeglRectangle b)
{
  json_object_set_int_member (o, "x", b.x);
  json_object_set_int_member (o, "y", b.y);
  json_object_set_int_member (o, "width", b.width);
  json_object_set_int_member (o, "height", b.height);
}

static JsonArray *
read_slices (gint width, gint height, JsonArray *list, SliceMode mode)
{
  gboolean clip = mode != SUBMITTED;
  g_autoptr (JsonArray) clean = json_array_new ();
  if (!clip && json_array_get_length (list) > 64) return NULL;
  for (guint i = 0; i < MIN (64u, json_array_get_length (list)); i++)
    {
      JsonObject *item;
      gboolean duplicate = FALSE;
      const gchar *keys[] = {"id","name","x","y","width","height","format","quality"};
      GeglRectangle b;
      JsonNode *node = json_array_get_element (list, i);
      JsonObject *o = JSON_NODE_HOLDS_OBJECT (node) ? json_node_get_object (node) : NULL;
      const gchar *name = o ? get_string (o,"name") : NULL;
      const gchar *id = o ? get_string (o,"id") : NULL;
      if (! name || ! *name || strlen (name) > 512 || ! id || ! *id ||
          strlen (id) > 128 || ! read_rect (width, height, o, &b, mode))
        {
          if (clip) continue;
          return NULL;
        }
      for (guint j = 0; j < json_array_get_length (clean); j++)
        if (g_str_equal (id, get_string (json_array_get_object_element (clean, j), "id")))
          duplicate = TRUE;
      if (duplicate)
        {
          if (clip) continue;
          return NULL;
        }
      item = json_object_new ();
      for (guint k = 0; k < G_N_ELEMENTS (keys); k++)
        json_object_set_member (item,keys[k],json_node_copy (json_object_get_member (o,keys[k])));
      set_rect (item, b);
      json_array_add_object_element (clean,item);
    }
  return g_steal_pointer (&clean);
}

JsonArray *
nc_web_slices (gint width, gint height, JsonArray *list, gboolean clip)
{
  return read_slices (width, height, list, clip ? VISIBLE : SUBMITTED);
}

JsonArray *
nc_web_merge (gint width, gint height, JsonArray *stored, JsonArray *submitted)
{
  g_autoptr (JsonArray) old = read_slices (width, height, stored, STORED);
  g_autoptr (JsonArray) edits = read_slices (width, height, submitted, SUBMITTED);
  g_autoptr (JsonArray) result = json_array_new ();
  JsonObject *hidden[64] = { NULL };
  guint count, cursor = 0;
  if (! edits) return NULL;

  for (guint i = 0; i < json_array_get_length (old); i++)
    {
      JsonObject *src = json_array_get_object_element (old, i);
      GeglRectangle visible, raw, next;
      gboolean shown = read_rect (width, height, src, &visible, VISIBLE);
      if (! shown) hidden[i] = src;

      for (guint j = 0; j < json_array_get_length (edits); j++)
        {
          JsonObject *edit = json_array_get_object_element (edits, j);
          if (! g_str_equal (get_string (src, "id"), get_string (edit, "id"))) continue;
          if (! shown) return NULL; /* ID reserved by an off-canvas slice */
          read_rect (width, height, edit, &next, SUBMITTED);
          if (gegl_rectangle_equal (&next, &visible))
            {
              read_rect (width, height, src, &raw, STORED);
              set_rect (edit, raw);
            }
          break;
        }
      /* A missing visible ID was deleted. Hidden IDs were never editable. */
    }
  /* Keep hidden slots while respecting the submitted order of visible IDs. */
  count = json_array_get_length (edits);
  for (guint i = 0; i < json_array_get_length (old) || cursor < count; i++)
    {
      JsonObject *o;
      if (i < 64 && hidden[i])
        o = hidden[i];
      else if (cursor < count)
        o = json_array_get_object_element (edits, cursor++);
      else
        continue;
      if (json_array_get_length (result) == 64) return NULL;
      json_array_add_object_element (result, json_object_ref (o));
    }
  return g_steal_pointer (&result);
}

/* Round shared edges alike, but preserve both sides of a clipped slice.
 * A span smaller than one pixel stays on the pixel containing its midpoint. */
static void
scale_span (gint *origin, gint *extent, gint source_size, gint target_size)
{
  double lo = (double) *origin * target_size / source_size;
  double hi = ((double) *origin + *extent) * target_size / source_size;
  double first = round (lo), end = round (hi);

  if (lo < 0 && hi > 0)
    {
      first = MIN (first, -1);
      end = MAX (end, 1);
    }
  if (lo < target_size && hi > target_size)
    {
      first = MIN (first, target_size - 1);
      end = MAX (end, target_size + 1);
    }
  if (first == end)
    {
      first = floor ((lo + hi) / 2);
      end = first + 1;
    }
  *origin = CLAMP (first, G_MININT, G_MAXINT);
  *extent = CLAMP (end - first, 1, G_MAXINT);
}

void
nc_scale_rect (GeglRectangle *bounds, gint sw, gint sh, gint w, gint h)
{
  scale_span (&bounds->x, &bounds->width, sw, w);
  scale_span (&bounds->y, &bounds->height, sh, h);
}

/* Axis-aligned transforms, including quarter turns. */
JsonArray *
nc_web_transform (JsonArray *stored, gint width, gint height,
                  double xx, double xy, double yx, double yy,
                  double tx, double ty)
{
  JsonArray *result = read_slices (0, 0, stored, STORED);
  for (guint i = 0; i < json_array_get_length (result); i++)
    {
      JsonObject *item = json_array_get_object_element (result, i);
      GeglRectangle b;
      double x0, y0, x1, y1;
      read_rect (0, 0, item, &b, STORED);
      if (xx > 0 && yy > 0 && xy == 0 && yx == 0 && tx == 0 && ty == 0)
        {
          nc_scale_rect (&b, width, height, round (xx * width), round (yy * height));
          set_rect (item, b);
          continue;
        }
      /* Opposite corners alone miss the extrema at arbitrary angles. */
      x0 = xx * b.x + xy * b.y + tx + MIN (0, xx * b.width) + MIN (0, xy * b.height);
      y0 = yx * b.x + yy * b.y + ty + MIN (0, yx * b.width) + MIN (0, yy * b.height);
      x1 = x0 + fabs (xx * b.width) + fabs (xy * b.height);
      y1 = y0 + fabs (yx * b.width) + fabs (yy * b.height);
      b.x = CLAMP (round (MIN (x0, x1)), G_MININT, G_MAXINT);
      b.y = CLAMP (round (MIN (y0, y1)), G_MININT, G_MAXINT);
      b.width = CLAMP (fabs (round (x1) - round (x0)), 1, G_MAXINT);
      b.height = CLAMP (fabs (round (y1) - round (y0)), 1, G_MAXINT);
      set_rect (item, b);
    }
  return result;
}

/* A seam map is not a uniform scale. Use the bounding box of the pixels
 * kept from each slice. A pixel belongs to the intersection of its column
 * and row bitsets. The caller already validated every source index. */
JsonArray *
nc_web_retarget (JsonArray *stored, gint sw, gint sh, gint w, gint h, const guint32 *map)
{
  JsonArray *result = read_slices (0, 0, stored, STORED);
  g_autofree guint64 *cols = g_new0 (guint64, sw);
  g_autofree guint64 *rows = g_new0 (guint64, sh);
  GeglRectangle bounds[64] = { 0 };

  for (guint i = 0; i < json_array_get_length (result); i++)
    {
      JsonObject *o = json_array_get_object_element (result, i);
      GeglRectangle b;
      if (! read_rect (sw, sh, o, &b, VISIBLE)) continue;
      for (gint x = b.x; x < b.x + b.width; x++) cols[x] |= G_GUINT64_CONSTANT (1) << i;
      for (gint y = b.y; y < b.y + b.height; y++) rows[y] |= G_GUINT64_CONSTANT (1) << i;
    }
  for (gint y = 0; y < h; y++)
    for (gint x = 0; x < w; x++)
      {
        guint32 src = GUINT32_FROM_LE (map[y*w+x]);
        guint64 bits = cols[src % sw] & rows[src / sw];
        while (bits)
          {
            guint i = (guint32) bits ? g_bit_nth_lsf ((guint32) bits, -1) :
                                       32 + g_bit_nth_lsf (bits >> 32, -1);
            GeglRectangle *b = &bounds[i];
            if (! b->width)
              *b = (GeglRectangle) { x, y, 1, 1 };
            else
              {
                gint right = MAX (b->x + b->width, x + 1);
                b->x = MIN (b->x, x);
                b->width = right - b->x;
                b->height = y + 1 - b->y;
              }
            bits &= bits - 1;
          }
      }
  for (guint i = 0; i < json_array_get_length (result); i++)
    {
      JsonObject *o = json_array_get_object_element (result, i);
      GeglRectangle raw, visible, b = bounds[i];
      read_rect (sw, sh, o, &raw, STORED);
      if (! read_rect (sw, sh, o, &visible, VISIBLE))
        {
          /* Keep the same distance outside a moved right or bottom edge. */
          if (raw.x >= sw) raw.x = MIN (G_MAXINT, (gint64) raw.x + w - sw);
          if (raw.y >= sh) raw.y = MIN (G_MAXINT, (gint64) raw.y + h - sh);
          set_rect (o, raw);
        }
      else if (! b.width)
        json_object_set_int_member (o, "x", w);
      else
        {
          b.x += raw.x - visible.x;
          b.y += raw.y - visible.y;
          b.width = MIN (G_MAXINT, (gint64) raw.width - visible.width + b.width);
          b.height = MIN (G_MAXINT, (gint64) raw.height - visible.height + b.height);
          set_rect (o, b);
        }
    }
  return result;
}
