/* SPDX-License-Identifier: GPL-3.0-or-later
 * Runtime projection nodes. Only the settings and filter coverage are stored in
 * XCF. Rebuild the connections after load, duplicate, undo, and redo. */
#include <gegl-plugin.h>
#include "gimp_next_color_mix.inc"
#include "core/gimpfilterstack.h"

/* Index 0 is composite gray, followed by red, green and blue. Neutral
 * channel pairs can be skipped entirely in the inner pixel loop. */
typedef struct {
  guint8 pair[4][2][4];
  guint active;
} NcBlendRanges;

typedef struct {
  GeglOperationPointComposer3 parent;
  NcColorMix color_mix;
  gboolean gradient, blend, masked, clipped;
  gdouble colors[2][3];
  NcBlendRanges ranges;
} NcComposite;

typedef GeglOperationPointComposer3Class NcCompositeClass;
static GType nc_composite_get_type (void);
G_DEFINE_TYPE (NcComposite, nc_composite, GEGL_TYPE_OPERATION_POINT_COMPOSER3)

static void
nc_composite_prepare (GeglOperation *op)
{
  const Babl *format = babl_format_with_space ("R'G'B'A float",
                                                gegl_operation_get_source_space (op, "input"));
  gegl_operation_set_format (op, "input", format);
  gegl_operation_set_format (op, "aux", format);
  gegl_operation_set_format (op, "aux2", babl_format ("Y float"));
  gegl_operation_set_format (op, "output", format);
}

static GeglRectangle
nc_composite_bounds (GeglOperation *op)
{
  const GeglRectangle *rect = gegl_operation_source_get_bounding_box (op, "input");
  return rect ? *rect : (GeglRectangle) { 0, 0, 0, 0 };
}

static inline gfloat
nc_luminance (const gfloat *rgba)
{
  return CLAMP (0.299f * rgba[0] + 0.587f * rgba[1] + 0.114f * rgba[2], 0.f, 1.f);
}

static inline gfloat
nc_coverage (const guint8 *r, gfloat value)
{
  gfloat v = 255.f * value;
  if (v < r[0] || v > r[3]) return 0;
  if (v < r[1]) return (v - r[0]) / (r[1] - r[0]);
  if (v > r[2]) return (r[3] - v) / (r[3] - r[2]);
  return 1;
}

static gboolean
nc_composite_process (GeglOperation *operation, gpointer input, gpointer aux, gpointer aux2,
                      gpointer output, glong samples, const GeglRectangle *roi, gint level)
{
  NcComposite *op = (NcComposite *) operation;
  const gfloat *src = input, *base = aux, *mask = aux2;
  gfloat *dst = output;
  if (! src) { memset (dst, 0, samples * 4 * sizeof (gfloat)); return TRUE; }
  for (glong i = 0; i < samples; i++, src += 4, dst += 4)
    {
      if (op->clipped)
        {
          memcpy (dst, src, 3 * sizeof (gfloat));
          dst[3] = mask ? src[3] * mask[i] : 0.f;
        }
      else if (op->masked && base && mask)
        {
          gfloat coverage = mask[i];
          for (gint c = 0; c < 4; c++)
            dst[c] = base[4*i+c] + coverage * (src[c] - base[4*i+c]);
        }
      else if (op->color_mix.kind) nc_color_mix (&op->color_mix,src,dst);
      else if (op->gradient)
        {
          gfloat v = nc_luminance (src);
          for (gint c = 0; c < 3; c++)
            dst[c] = op->colors[0][c] + v * (op->colors[1][c] - op->colors[0][c]);
          dst[3] = src[3];
        }
      else
        {
          gfloat coverage = 1.f;
          if (op->blend)
            {
              const gfloat *under = base && base[4*i+3] > 0.f ? base + 4*i : NULL;
              for (guint c = 0; c < 4 && coverage > 0.f; c++)
                {
                  if (! (op->ranges.active & (1u << c))) continue;
                  coverage *= nc_coverage (op->ranges.pair[c][0], c ? src[c-1] : nc_luminance (src));
                  if (under)
                    coverage *= nc_coverage (op->ranges.pair[c][1], c ? under[c-1] : nc_luminance (under));
                }
            }
          for (gint c = 0; c < 3; c++) dst[c] = src[c];
          dst[3] = src[3] * coverage;
        }
    }
  return TRUE;
}

static void
nc_composite_class_init (NcCompositeClass *klass)
{
  GeglOperationClass *op = GEGL_OPERATION_CLASS (klass);
  op->prepare = nc_composite_prepare;
  op->get_bounding_box = nc_composite_bounds;
  GEGL_OPERATION_POINT_COMPOSER3_CLASS (klass)->process = nc_composite_process;
  gegl_operation_class_set_keys (op, "name", "nc:layer-composite", "categories", "hidden", NULL);
}

static void
nc_composite_init (NcComposite *self)
{
  self->gradient = self->masked = self->blend = FALSE;
}

static gboolean
nc_blend_pair (JsonObject    *pair,
               NcBlendRanges *ranges,
               guint          channel)
{
  const guint8 identity[] = { 0, 0, 255, 255 };
  for (guint i = 0; i < 2; i++)
    {
      JsonNode *n = json_object_get_member (pair, i ? "underlying" : "thisLayer");
      guint8 *row = ranges->pair[channel][i];
      if (! n || ! JSON_NODE_HOLDS_ARRAY (n) || json_array_get_length (json_node_get_array (n)) != 4)
        return FALSE;
      for (guint j = 0; j < 4; j++)
        {
          JsonNode *v = json_array_get_element (json_node_get_array (n), j);
          if (json_node_get_value_type (v) != G_TYPE_INT64 || json_node_get_int (v) < 0 ||
              json_node_get_int (v) > 255 || (j && json_node_get_int (v) < row[j-1]))
            return FALSE;
          row[j] = json_node_get_int (v);
        }
      if (memcmp (row, identity, 4)) ranges->active |= 1u << channel;
    }
  return TRUE;
}

static gboolean
nc_blend_ranges (JsonObject    *style,
                 NcBlendRanges *ranges)
{
  JsonNode *node = json_object_get_member (style, "blendIf");
  JsonObject *blend;
  gboolean enabled;

  if (! node) return TRUE;
  if (! JSON_NODE_HOLDS_OBJECT (node)) return FALSE;
  blend = json_node_get_object (node);
  if (! get_bool (blend, "enabled", &enabled)) return FALSE;
  if (! enabled) return TRUE;
  if (! nc_blend_pair (blend, ranges, 0)) return FALSE;
  node = json_object_get_member (blend, "channels");
  if (! node) return TRUE;
  if (! JSON_NODE_HOLDS_OBJECT (node)) return FALSE;
  for (guint c = 1; c <= 3; c++)
    {
      JsonNode *pair = json_object_get_member (json_node_get_object (node), curve_channels[c]);
      if (pair && (! JSON_NODE_HOLDS_OBJECT (pair) ||
                   ! nc_blend_pair (json_node_get_object (pair), ranges, c)))
        return FALSE;
    }
  return TRUE;
}

static const guint8 *
nc_filter_mask (GimpItem *item, guint *width, guint *height)
{
  const GimpParasite *p = gimp_item_parasite_find (item, NC_FILTER_MASK);
  guint32 length, dims[2];
  const guint8 *data = p ? gimp_parasite_get_data (p, &length) : NULL;
  if (! data || length < 9 || length > MAX_BINARY) return NULL;
  memcpy (dims, data, 8);
  *width = GUINT32_FROM_BE (dims[0]);
  *height = GUINT32_FROM_BE (dims[1]);
  if (! *width || ! *height || *width > GIMP_MAX_IMAGE_SIZE || *height > GIMP_MAX_IMAGE_SIZE ||
      (guint64) *width * *height != length - 8) return NULL;
  return data + 8;
}

/* The editor and byte export must see the same samples as the live graph. */
static GeglBuffer *
nc_filter_mask_buffer (const guint8 *pixels, guint mw, guint mh, gint w, gint h)
{
  const Babl *format = babl_format ("Y u8");
  g_autoptr (GeglBuffer) input = gegl_buffer_new (GEGL_RECTANGLE (0, 0, mw, mh), format);
  GeglBuffer *resized;

  gegl_buffer_set (input, NULL, 0, format, pixels, GEGL_AUTO_ROWSTRIDE);
  if (mw == w && mh == h)
    return g_steal_pointer (&input);
  resized = gegl_buffer_new (GEGL_RECTANGLE (0, 0, w, h), format);
  gimp_gegl_apply_scale (input, NULL, NULL, resized, GIMP_INTERPOLATION_LINEAR,
                         (gdouble) w / mw, (gdouble) h / mh);
  return resized;
}

typedef struct {
  GeglNode *original, *translate, *crop, *gradient, *mix, *buffer, *blend;
  GeglNode *clip, *clip_source;
  gint x, y, w, h;
  NcBlendRanges ranges;
  guint32 colors[2];
  NcColorMix color_mix;
  const GimpParasite *mask;
  gchar *version;
  gboolean adjusted, has_gradient, has_blend;
} NcGraph;

static void
nc_graph_free (gpointer ptr)
{
  NcGraph *g = ptr;
  g_free (g->version);
  g_free (g);
}

static GeglNode *
nc_effect_node (GeglNode *parent)
{
  static gpointer klass;
  if (! klass) klass = g_type_class_ref (nc_composite_get_type ());
  return gegl_node_new_child (parent, "operation", "nc:layer-composite", NULL);
}

static void
nc_sync_layer (GimpLayer  *layer,
               GeglBuffer *coverage)
{
  GimpItem *item = GIMP_ITEM (layer);
  GimpDrawable *drawable = GIMP_DRAWABLE (layer);
  NcGraph *g = g_object_get_data (G_OBJECT (layer), "nc-effects-graph");
  const GimpParasite *mask = gimp_item_parasite_find (item, NC_FILTER_MASK);
  g_autoptr (JsonObject) adj = snapshot_parasite_json (item, ADJUSTMENT_PARASITE_NAME);
  g_autoptr (JsonObject) styles = snapshot_parasite_json (item, STYLES_PARASITE_NAME);
  NcBlendRanges ranges = { 0 };
  gboolean blend = styles && nc_blend_ranges (styles, &ranges) && ranges.active;
  NcColorMix color_mix={0};
  gboolean gradient = adj && (str_eq (get_string (adj, "kind"), "gradient-map") || nc_read_mix (adj,&color_mix));
  guint32 colors[2] = { 0, 0xffffff };
  const gchar *version = parasite_string (item, NC_FILTER_MASK_VERSION);
  GeglNode *source, *stack, *out, *before, *after;
  NcComposite *op;
  gint x, y, w, h;
  if (! g && ! adj && ! mask && ! blend && ! coverage) return;
  if (gradient)
    for (guint i = 0; i < 2; i++)
      {
        const gchar *color = get_string (adj, i ? "endColor" : "startColor");
        if (valid_hex (color)) colors[i] = g_ascii_strtoull (color + 1, NULL, 16);
      }
  gimp_item_get_offset (item, &x, &y);
  w = gimp_item_get_width (item);
  h = gimp_item_get_height (item);
  if (g && ! coverage && ! g->clip && g->x == x && g->y == y && g->w == w && g->h == h &&
      g->adjusted == !!adj && g->has_blend == blend && g->has_gradient == gradient &&
      ! memcmp (&g->color_mix,&color_mix,sizeof (color_mix)) &&
      ! memcmp (&g->ranges, &ranges, sizeof (ranges)) && ! memcmp (g->colors, colors, sizeof (colors)) &&
      g->mask == mask && ! g_strcmp0 (g->version, version)) return;

  source = gimp_drawable_get_source_node (drawable);
  stack = gimp_filter_stack_get_graph (GIMP_FILTER_STACK (gimp_drawable_get_filters (drawable)));
  out = gegl_node_get_output_proxy (source, "output");
  if (! g)
    {
      g = g_new0 (NcGraph, 1);
      g->original = gegl_node_get_producer (stack, "input", NULL);
      if (! g->original) { g_free (g); return; }
      g_object_set_data_full (G_OBJECT (layer), "nc-effects-graph", g, nc_graph_free);
    }
  g->x = x; g->y = y; g->w = w; g->h = h;
  g->adjusted = !!adj; g->has_blend = blend; g->has_gradient = gradient;
  g->ranges = ranges;
  g->color_mix=color_mix;
  memcpy (g->colors, colors, sizeof (colors));
  g->mask = mask;
  g_free (g->version);
  g->version = g_strdup (version);

  /* Layer input is the live composite below this layer. Translate from image
   * coordinates before feeding the local filter stack or the Blend If test. */
  if (adj || blend)
    {
      if (! g->translate)
        {
          g->translate = gegl_node_new_child (source, "operation", "gegl:translate", NULL);
          g->crop = gegl_node_new_child (source, "operation", "gegl:crop", NULL);
          gegl_node_link_many (gegl_node_get_input_proxy (source, "input"), g->translate, g->crop, NULL);
        }
      gegl_node_set (g->translate, "x", -(gdouble) x, "y", -(gdouble) y, NULL);
      gegl_node_set (g->crop, "width", (gdouble) w, "height", (gdouble) h, NULL);
    }
  before = adj ? g->crop : g->original;
  if (gradient)
    {
      if (g->gradient) gegl_node_remove_child (source, g->gradient);
      g->gradient = nc_effect_node (source);
      op = (NcComposite *) gegl_node_get_gegl_operation (g->gradient);
      op->gradient = TRUE;
      op->color_mix=color_mix;
      for (guint i = 0; i < 2; i++)
        for (guint c = 0; c < 3; c++)
          op->colors[i][c] = ((colors[i] >> (16 - c * 8)) & 255) / 255.;
      gegl_node_link (before, g->gradient);
      before = g->gradient;
    }
  gegl_node_link (before, stack);
  after = stack;
  if (mask)
    {
      guint mw, mh;
      const guint8 *pixels = nc_filter_mask (item, &mw, &mh);
      if (pixels)
        {
          g_autoptr (GeglBuffer) input = nc_filter_mask_buffer (pixels, mw, mh, w, h);

          if (! g->mix)
            {
              g->mix = nc_effect_node (source);
              ((NcComposite *) gegl_node_get_gegl_operation (g->mix))->masked = TRUE;
              g->buffer = gegl_node_new_child (source, "operation", "gegl:buffer-source", NULL);
            }
          gegl_node_set (g->buffer, "buffer", input, NULL);
          gegl_node_connect (stack, "output", g->mix, "input");
          /* A native adjustment (gradient or color mixer) runs before
           * the GEGL filters. A black mask must bypass that step too. */
          gegl_node_connect (adj ? g->crop : g->original, "output", g->mix, "aux");
          gegl_node_connect (g->buffer, "output", g->mix, "aux2");
          after = g->mix;
        }
    }
  if (g->blend) { gegl_node_remove_child (source, g->blend); g->blend = NULL; }
  if (blend)
    {
      g->blend = nc_effect_node (source);
      op = (NcComposite *) gegl_node_get_gegl_operation (g->blend);
      op->blend = TRUE;
      op->ranges = ranges;
      gegl_node_connect (after, "output", g->blend, "input");
      gegl_node_connect (g->crop, "output", g->blend, "aux");
      after = g->blend;
    }
  /* Clipping belongs to the composite, outside the editable stack.
   * Otherwise a black filter mask can reveal pixels beyond the base, and
   * a selection can crop a temporary filter when it is re-created. */
  if (coverage)
    {
      if (! g->clip)
        {
          g->clip = nc_effect_node (source);
          ((NcComposite *) gegl_node_get_gegl_operation (g->clip))->clipped = TRUE;
          g->clip_source = gegl_node_new_child (source, "operation", "gegl:buffer-source", NULL);
          gegl_node_connect (g->clip_source, "output", g->clip, "aux2");
          g_object_set_data (G_OBJECT (layer), "nc-clip-src", g->clip_source);
        }
      gegl_node_set (g->clip_source, "buffer", coverage, NULL);
      gegl_node_link (after, g->clip);
      after = g->clip;
    }
  else if (g->clip)
    {
      g_object_set_data (G_OBJECT (layer), "nc-clip-src", NULL);
      gegl_node_remove_child (source, g->clip);
      gegl_node_remove_child (source, g->clip_source);
      g->clip = g->clip_source = NULL;
    }
  gegl_node_link (after, out);
  gimp_drawable_update (drawable, 0, 0, -1, -1);
}
