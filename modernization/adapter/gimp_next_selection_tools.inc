/* SPDX-License-Identifier: GPL-3.0-or-later
 * Image-guided selections. Only the native selection is ever modified.
 * Coordinates are in document space, independent of the selected layer. */

typedef struct
{
  gint width, height;
  guint8 *rgba;
} SelectionImage;

static gint
selection_distance (const guint8 *a,
                    const guint8 *b)
{
  gint d = 0;
  for (gint c = 0; c < 4; c++)
    d = MAX (d, ABS ((gint) a[c] - b[c]));
  return d;
}

/* Rasterize the continuous brush footprint, including single dabs. */
static guint8 *
selection_stroke (const GimpVector2 *points,
                  guint              n,
                  gint               width,
                  gint               height,
                  gdouble            scale,
                  gdouble            size)
{
  cairo_surface_t *surface = cairo_image_surface_create (CAIRO_FORMAT_A8, width, height);
  cairo_t         *cr = cairo_create (surface);
  guint8          *result = NULL;

  cairo_set_line_cap (cr, CAIRO_LINE_CAP_ROUND);
  cairo_set_line_join (cr, CAIRO_LINE_JOIN_ROUND);
  cairo_set_line_width (cr, MAX (1.5, scale * size));
  cairo_move_to (cr, points[0].x * scale, points[0].y * scale);
  for (guint i = 0; i < n; i++)
    cairo_line_to (cr, points[i].x * scale, points[i].y * scale);
  cairo_stroke (cr);
  cairo_surface_flush (surface);
  if (cairo_status (cr) == CAIRO_STATUS_SUCCESS)
    {
      const guint8 *data = cairo_image_surface_get_data (surface);
      gint stride = cairo_image_surface_get_stride (surface);
      result = g_malloc_n (width, height);
      for (gint y = 0; y < height; y++)
        memcpy (result + y * width, data + y * stride, width);
    }
  cairo_destroy (cr);
  cairo_surface_destroy (surface);
  return result;
}

static inline gint
selection_neighbors (gint  i,
                     gint  w,
                     gint  length,
                     gint *adjacent)
{
  gint n = 0;
  if (i % w) adjacent[n++] = i - 1;
  if (i % w != w - 1) adjacent[n++] = i + 1;
  if (i >= w) adjacent[n++] = i - w;
  if (i < length - w) adjacent[n++] = i + w;
  return n;
}

/* Multi-source grow. The original seed limits drift across a gradient;
 * the adjacent-pixel test stops at hard boundaries even inside the brush. */
static gboolean
quick_selection (const SelectionImage *img,
                 const GimpVector2    *points,
                 guint                 n,
                 gdouble               scale,
                 gdouble               size,
                 gint                  tolerance,
                 guint8               *out)
{
  gint w = img->width, h = img->height, length = w * h;
  g_autofree guint8 *stroke = selection_stroke (points, n, w, h, scale, size);
  g_autofree guint8 *line = selection_stroke (points, n, w, h, scale, 1);
  g_autofree gint *queue = g_new (gint, length);
  g_autofree gint *origin = g_new (gint, length);
  gint head = 0, tail = 0;

  if (! stroke || ! line) return FALSE;
  /* A stationary click seeds exactly one pixel. A fractional dab straddling
   * an edge must not start a second flood in the background. */
  if (n == 1 || (n == 2 && points[0].x == points[1].x && points[0].y == points[1].y))
    {
      memset (line, 0, length);
      line[(gint) (points[0].y * scale) * w + (gint) (points[0].x * scale)] = 255;
    }
  for (gint i = 0; i < length; i++)
    if (line[i] >= 96 && img->rgba[i * 4 + 3] > 0)
      {
        origin[i] = i;
        out[i] = 255;
        queue[tail++] = i;
      }
  while (head < tail)
    {
      gint i = queue[head++], neighbors[4];
      gint count = selection_neighbors (i, w, length, neighbors);
      for (gint k = 0; k < count; k++)
        {
          gint j = neighbors[k];
          gint local = stroke[j] ? tolerance * 2 : tolerance;
          if (out[j] || ! img->rgba[j*4+3]) continue;
          if (selection_distance (&img->rgba[i*4], &img->rgba[j*4]) > local ||
              selection_distance (&img->rgba[origin[i]*4], &img->rgba[j*4]) > local * 2)
            continue;
          origin[j] = origin[i];
          out[j] = 255;
          queue[tail++] = j;
        }
    }
  return tail > 0;
}

/* When instance detection is unavailable, estimate background from samples
 * around the box. Keep the connected foreground at the click, or the largest
 * component within a dragged rectangle. Never replace a miss with a box. */
static gboolean
pick_contrast_object (const SelectionImage *img,
                      const GimpVector2    *points,
                      guint                 n,
                      gdouble               scale,
                      gint                  tolerance,
                      guint8               *out)
{
  gint w = img->width, h = img->height, length = w * h;
  gint x0 = CLAMP ((gint) (points[0].x * scale), 0, w - 1);
  gint y0 = CLAMP ((gint) (points[0].y * scale), 0, h - 1);
  gint x1 = CLAMP ((gint) (points[n-1].x * scale), 0, w - 1);
  gint y1 = CLAMP ((gint) (points[n-1].y * scale), 0, h - 1);
  gboolean click = ABS (x1 - x0) < 4 || ABS (y1 - y0) < 4;
  gint left = click ? 0 : MIN (x0, x1), top = click ? 0 : MIN (y0, y1);
  gint right = click ? w - 1 : MAX (x0, x1), bottom = click ? h - 1 : MAX (y0, y1);
  gint samples[64], hits[64] = { 0 }, used = 0;
  g_autofree gint *queue = g_new (gint, length);
  g_autofree guint8 *state = g_malloc0 (length);
  gint best = 0, best_start = 0, tail = 0;

  for (gint i = 0; i < 64; i++)
    {
      gint side = i / 16;
      gint x = side < 2 ? (side ? right : left) : left + (right-left) * (i % 16) / 15;
      gint y = side >= 2 ? (side == 2 ? top : bottom) : top + (bottom-top) * (i % 16) / 15;
      gint j = y*w+x, k;
      for (k = 0; k < used; k++)
        if (selection_distance (img->rgba + samples[k]*4, img->rgba + j*4) <= tolerance)
          break;
      if (k == used) samples[used++] = j;
      hits[k]++;
    }
  for (gint y = top; y <= bottom; y++)
    for (gint x = left; x <= right; x++)
      {
        gint i = y*w+x;
        if (! img->rgba[i*4+3]) continue;
        state[i] = 1;
        for (gint k = 0; k < used; k++)
          if (hits[k] >= 4 && selection_distance (img->rgba + samples[k]*4, img->rgba + i*4) <= tolerance)
            {
              state[i] = 0;
              break;
            }
      }
  for (gint i = click ? y0*w+x0 : 0; i < length; i++)
    {
      if (state[i])
        {
          gint start = tail;
          queue[tail++] = i;
          state[i] = 0;
          for (gint head = start; head < tail; head++)
            {
              gint neighbors[4], count = selection_neighbors (queue[head], w, length, neighbors);
              for (gint k = 0; k < count; k++)
                if (state[neighbors[k]])
                  {
                    state[neighbors[k]] = 0;
                    queue[tail++] = neighbors[k];
                  }
            }
          if (tail - start > best)
            {
              best = tail - start;
              best_start = start;
            }
        }
      if (click) break;
    }
  if (! best || best == (right-left+1)*(bottom-top+1)) return FALSE;
  for (gint i = best_start; i < best_start + best; i++)
    out[queue[i]] = img->rgba[queue[i]*4+3];
  return TRUE;
}

/* Estimate coverage by projecting each mixed edge color onto the local
 * background-to-foreground color line. Alpha participates in the fit, so
 * isolated artwork and subjects against transparent backgrounds also work.
 * Samples with colors far from either side retain their original coverage. */
static gfloat
refined_coverage (const SelectionImage *img,
                  const gfloat         *coverage,
                  gint                  x,
                  gint                  y,
                  gint                  radius)
{
  gint w = img->width, h = img->height, i = y*w+x;
  gint samples[2][4] = {{ 0 }}, counts[2] = { 0 };
  gdouble delta[4], pixel[4], magnitude = 0, dot = 0, residual = 0;
  gdouble alpha, confidence;

  for (gint ring = 1; ring <= 2; ring++)
    {
      gint r = MAX (1, radius * ring / 2);
      for (gint dy = -1; dy <= 1; dy++)
        for (gint dx = -1; dx <= 1; dx++)
          {
            gint sx = x + dx * r, sy = y + dy * r;
            gint j, side;
            if ((! dx && ! dy) || sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
            j = sy*w+sx;
            if (coverage[j] > 0.2f && coverage[j] < 0.8f) continue;
            side = coverage[j] >= 0.5f;
            counts[side]++;
            for (gint c = 0; c < 4; c++) samples[side][c] += img->rgba[j*4+c];
          }
    }
  if (! counts[0] || ! counts[1]) return coverage[i];
  for (gint c = 0; c < 4; c++)
    {
      gdouble bg = (gdouble) samples[0][c] / counts[0];
      delta[c] = (gdouble) samples[1][c] / counts[1] - bg;
      pixel[c] = (gdouble) img->rgba[i*4+c] - bg;
      magnitude += delta[c] * delta[c];
      dot += pixel[c] * delta[c];
    }
  if (magnitude <= 144) return coverage[i];
  alpha = CLAMP (dot / magnitude, 0.0, 1.0);
  for (gint c = 0; c < 4; c++)
    {
      gdouble err = pixel[c] - alpha * delta[c];
      residual += err * err;
    }
  confidence = CLAMP ((magnitude - 144) / 1400, 0, 1) *
               CLAMP (1 - residual / (1200 + magnitude * 0.2), 0, 1);
  return coverage[i] + confidence * (alpha - coverage[i]);
}

static gboolean
refine_selection_edge (Request           *r,
                       const GimpVector2 *points,
                       guint              count,
                       gint               size,
                       gint               radius)
{
  GimpImage *image = r->doc->image;
  GimpChannel *selection = gimp_image_get_mask (image);
  GeglBuffer *mask = gimp_drawable_get_buffer (GIMP_DRAWABLE (selection));
  g_autoptr (GeglBuffer) result = NULL;
  gint width = gimp_image_get_width (image), height = gimp_image_get_height (image);
  gint x0, y0, w, h, right, bottom;
  gboolean changed = FALSE;

  if (! gimp_item_bounds (GIMP_ITEM (selection), &x0, &y0, &w, &h))
    return fail (r, "NO_SELECTION", "Make a selection before refining edges", "selection");
  right = MIN (width, x0 + w + radius);
  bottom = MIN (height, y0 + h + radius);
  x0 = MAX (0, x0 - radius);
  y0 = MAX (0, y0 - radius);
  if (count)
    {
      gint minx = width, miny = height, maxx = 0, maxy = 0;
      for (guint i = 0; i < count; i++)
        {
          minx = MIN (minx, (gint) points[i].x - size / 2 - 2);
          miny = MIN (miny, (gint) points[i].y - size / 2 - 2);
          maxx = MAX (maxx, (gint) points[i].x + size / 2 + 2);
          maxy = MAX (maxy, (gint) points[i].y + size / 2 + 2);
        }
      x0 = MAX (x0, minx);
      y0 = MAX (y0, miny);
      right = MIN (right, maxx);
      bottom = MIN (bottom, maxy);
    }
  result = gegl_buffer_dup (mask);
  /* Read from the original selection for all tiles, including their halos.
   * Apply the result once, for one undo step with no seams between tiles. */
  for (gint y = y0; y < bottom; y += 384)
    for (gint x = x0; x < right; x += 384)
      {
        GeglRectangle core = { x, y, MIN (384, right-x), MIN (384, bottom-y) };
        GeglRectangle rect = { MAX (0, x-radius), MAX (0, y-radius), 0, 0 };
        g_autofree guint8 *stroke = NULL;
        g_autofree gfloat *buffer = NULL;
        g_autofree guint8 *rgba = NULL;
        g_autofree gfloat *out = NULL;
        gboolean dirty = FALSE, have_fg = FALSE, have_bg = FALSE;
        SelectionImage img;
        rect.width = MIN (x+core.width+radius, width) - rect.x;
        rect.height = MIN (y+core.height+radius, height) - rect.y;
        if (count)
          {
            g_autofree GimpVector2 *local = g_new (GimpVector2, count);
            for (guint j = 0; j < count; j++)
              local[j] = (GimpVector2) { points[j].x-x, points[j].y-y };
            stroke = selection_stroke (local, count, core.width, core.height, 1, size);
            if (! stroke) return invalid (r, "points");
          }
        buffer = g_new (gfloat, rect.width * rect.height);
        gegl_buffer_get (mask, &rect, 1, babl_format ("Y float"), buffer,
                         GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
        for (gint i = 0; i < rect.width * rect.height && ! (have_fg && have_bg); i++)
          {
            if (buffer[i] <= 0.2f) have_bg = TRUE;
            if (buffer[i] >= 0.8f) have_fg = TRUE;
          }
        if (! have_fg || ! have_bg) continue;
        rgba = g_malloc_n (rect.width * rect.height, 4);
        gimp_next_projection_read_pixels (image, &rect, 1, babl_format ("R'aG'aB'aA u8"),
                                          rgba, rect.width * 4);
        img = (SelectionImage) { rect.width, rect.height, rgba };
        out = g_new (gfloat, core.width * core.height);
        for (gint dy = 0; dy < core.height; dy++)
          for (gint dx = 0; dx < core.width; dx++)
            {
              gint sx = x+dx-rect.x, sy = y+dy-rect.y;
              gint j = dy*core.width+dx;
              gfloat before = buffer[sy*rect.width+sx], value;
              out[j] = before;
              if (stroke && ! stroke[j]) continue;
              value = refined_coverage (&img, buffer, sx, sy, radius);
              out[j] += (value-before) * (stroke ? stroke[j]/255.0f : 1.0f);
              if (fabs (out[j] - before) >= 1.0/65535) dirty = TRUE;
            }
        if (dirty)
          {
            gegl_buffer_set (result, &core, 0, babl_format ("Y float"), out, GEGL_AUTO_ROWSTRIDE);
            changed = TRUE;
          }
      }
  if (! changed)
    return fail (r, "NO_EDGE", "No change detected. Brush across a contrasting selection edge or increase the radius.", "selection");
  gimp_channel_select_buffer (selection, count ? "Refine Edge Brush" : "Refine Hair",
                              result, 0, 0, GIMP_CHANNEL_OP_REPLACE, FALSE, 0, 0);
  r->doc->revision++;
  return TRUE;
}

/* The Mac helper returns a low-resolution foreground instance map. Only
 * the chosen instance's coverage is sent here. Restrict the frame size and
 * validate every dimension before resampling into a native channel. */
static gboolean
edge_selection_command (Request *r)
{
  JsonObject *args = r->args;
  const gchar *kind = get_string (args, "kind");
  gboolean quick = str_eq (kind, "quick");
  gboolean object = str_eq (kind, "object");
  gboolean hair = str_eq (kind, "hair");
  gboolean brush = str_eq (kind, "refine");
  GimpImage *image = r->doc->image;
  GimpChannel *mask = gimp_image_get_mask (image);
  gint width = gimp_image_get_width (image), height = gimp_image_get_height (image);
  gint64 size = 36, radius = 12, tolerance = 24;
  gint op;
  g_autofree GimpVector2 *points = NULL;
  g_autofree guint8 *coverage = NULL;
  g_autoptr (GeglBuffer) buffer = NULL;
  guint n = 0;
  gdouble scale;
  GeglRectangle rect;
  gint length;

  if (! quick && ! object && ! hair && ! brush) return invalid (r, "kind");
  if (! enum_by_nick (GIMP_TYPE_CHANNEL_OPS, optional_string (args, "mode", "replace"), &op) ||
      ((hair || brush) && op != GIMP_CHANNEL_OP_REPLACE)) return invalid (r, "mode");
  if (json_object_has_member (args, "size") &&
      (! get_int (args, "size", &size) || size < 1 || size > 1000)) return invalid (r, "size");
  if (json_object_has_member (args, "radius") &&
      (! get_int (args, "radius", &radius) || radius < 1 || radius > 96)) return invalid (r, "radius");
  if (json_object_has_member (args, "tolerance") &&
      (! get_int (args, "tolerance", &tolerance) || tolerance < 0 || tolerance > 120)) return invalid (r, "tolerance");
  if (! hair)
    {
      JsonArray *array;
      JsonNode *node = json_object_get_member (args, "points");
      if (! node || ! JSON_NODE_HOLDS_ARRAY (node)) return invalid (r, "points");
      array = json_node_get_array (node);
      n = json_array_get_length (array);
      if (! n || n > (object ? 2 : 4096)) return invalid (r, "points");
      points = g_new (GimpVector2, n);
      for (guint i = 0; i < n; i++)
        {
          JsonNode *pt = json_array_get_element (array, i);
          if (! JSON_NODE_HOLDS_OBJECT (pt) ||
              ! get_number (json_node_get_object (pt), "x", &points[i].x) ||
              ! get_number (json_node_get_object (pt), "y", &points[i].y) ||
              points[i].x < 0 || points[i].x >= width || points[i].y < 0 || points[i].y >= height)
            return invalid (r, "points");
        }
    }
  if (hair || brush)
    return refine_selection_edge (r, points, n, size, radius);

  scale = MIN (1.0, sqrt (8000000.0 / ((gdouble) width * height)));
  scale = MIN (scale, 32760.0 / MAX (width, height)); /* Cairo surface limit */
  rect = (GeglRectangle) { 0, 0, ceil (width*scale), ceil (height*scale) };
  length = rect.width * rect.height;
  coverage = g_malloc0 (length);
  if (object && json_object_has_member (args, "instance"))
    {
      gint64 mw, mh;
      const gchar *encoded = get_string (args, "instance");
      g_autofree guint8 *samples = NULL;
      gsize len;
      if (! encoded || ! get_int (args, "mapWidth", &mw) || mw < 1 || mw > 1536 ||
          ! get_int (args, "mapHeight", &mh) || mh < 1 || mh > 1536)
        return invalid (r, "instance");
      samples = g_base64_decode (encoded, &len);
      if (len != (gsize) (mw*mh) || ! memchr (samples, 255, len))
        return invalid (r, "instance");
      for (gint y = 0; y < rect.height; y++)
        for (gint x = 0; x < rect.width; x++)
          {
            gdouble sx = MAX (0.0, (x + 0.5) * mw / rect.width - 0.5);
            gdouble sy = MAX (0.0, (y + 0.5) * mh / rect.height - 0.5);
            gint x0 = (gint) sx, y0 = (gint) sy;
            gint x1 = MIN (x0+1, mw-1), y1 = MIN (y0+1, mh-1);
            gdouble dx = sx-x0, dy = sy-y0;
            coverage[y*rect.width+x] = (1-dy) * ((1-dx)*samples[y0*mw+x0] + dx*samples[y0*mw+x1]) +
                                           dy * ((1-dx)*samples[y1*mw+x0] + dx*samples[y1*mw+x1]) + 0.5;
          }
    }
  else
    {
      g_autofree guint8 *pixels = g_malloc_n (length, 4);
      SelectionImage img = { rect.width, rect.height, pixels };
      gimp_next_projection_read_pixels (image, &rect, scale, babl_format ("R'aG'aB'aA u8"),
                                        pixels, rect.width * 4);
      if (quick && ! quick_selection (&img, points, n, scale, size, tolerance, coverage))
        return fail (r, "NO_EDGE", "Brush over visible artwork to grow the selection", "points");
      if (object && ! pick_contrast_object (&img, points, n, scale, tolerance, coverage))
        return fail (r, "NO_EDGE", "No distinct object found. Drag a box around the subject with a little background.", "points");
    }
  buffer = gegl_buffer_new (&rect, babl_format ("Y u8"));
  gegl_buffer_set (buffer, &rect, 0, babl_format ("Y u8"), coverage, GEGL_AUTO_ROWSTRIDE);
  if (scale < 1.0)
    {
      GeglRectangle full = { 0, 0, width, height };
      GeglBuffer *expanded = gegl_buffer_new (&full, babl_format ("Y u8"));
      g_autofree guint8 *tile = g_malloc (512*512);
      for (gint y = 0; y < height; y += 512)
        for (gint x = 0; x < width; x += 512)
          {
            GeglRectangle part = { x, y, MIN (512, width-x), MIN (512, height-y) };
            gegl_buffer_get (buffer, &part, 1.0/scale, babl_format ("Y u8"), tile,
                             GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_CLAMP);
            gegl_buffer_set (expanded, &part, 0, babl_format ("Y u8"), tile, GEGL_AUTO_ROWSTRIDE);
          }
      g_object_unref (buffer);
      buffer = expanded;
    }
  gimp_channel_select_buffer (mask, quick ? "Quick Selection" : "Object Selection",
                              buffer, 0, 0, op, FALSE, 0, 0);
  r->doc->revision++;
  return TRUE;
}
