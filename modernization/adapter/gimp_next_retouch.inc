/* SPDX-License-Identifier: GPL-3.0-or-later
 * Retouch against immutable source tiles. All coordinates on the wire are
 * canvas coordinates. GEGL buffers and undo rectangles are layer-local. */
static GimpLayer *
retouch_target (Request *r)
{
  GimpLayer *layer = lookup_layer (r, "layerId");
  GimpItem *item = GIMP_ITEM (layer);
  if (! layer || gimp_image_get_base_type (r->doc->image) == GIMP_INDEXED ||
      GIMP_IS_GROUP_LAYER (layer) || has_live_source (layer) ||
      gimp_item_parasite_find (item, SMART_META) ||
      gimp_item_parasite_find (item, SHAPE_PARASITE_NAME) ||
      gimp_item_parasite_find (item, ADJUSTMENT_PARASITE_NAME) ||
      gimp_item_is_content_locked (item, NULL) || gimp_layer_is_alpha_locked (layer, NULL))
    {
      fail (r, "INVALID_TARGET", "Choose a pixel layer with pixels and transparency unlocked", "layerId");
      return NULL;
    }
  return layer;
}

static void
retouch_commit (GimpDrawable        *drawable,
                GeglBuffer          *result,
                const GeglRectangle *area,
                const gchar         *label)
{
  gimp_drawable_push_undo (drawable, label, NULL, area->x, area->y, area->width, area->height);
  gegl_buffer_copy (result, area, GEGL_ABYSS_NONE, gimp_drawable_get_buffer (drawable), area);
  gimp_drawable_update (drawable, area->x, area->y, area->width, area->height);
}

static gboolean
retouch_drag (Request       *r,
              GimpItem      *item,
              GeglRectangle *area,
              gint          *dx,
              gint          *dy)
{
  GimpImage *image = r->doc->image;
  GimpChannel *sel = gimp_image_get_mask (image);
  gint ox, oy;
  if (! optional_offset (r->args, "dx", dx) || ! optional_offset (r->args, "dy", dy) ||
      (! *dx && ! *dy))
    return invalid (r, "dx");
  if (gimp_channel_is_empty (sel) ||
      ! gimp_item_bounds (GIMP_ITEM (sel), &area->x, &area->y, &area->width, &area->height))
    return fail (r, "INVALID_ARGUMENT", "Make a selection first", "selection");
  gimp_item_get_offset (item, &ox, &oy);
  if (area->x + MIN (0,*dx) < MAX (ox,0) || area->y + MIN (0,*dy) < MAX (oy,0) ||
      area->x + area->width + MAX (0,*dx) > MIN (ox + gimp_item_get_width (item), gimp_image_get_width (image)) ||
      area->y + area->height + MAX (0,*dy) > MIN (oy + gimp_item_get_height (item), gimp_image_get_height (image)))
    return fail (r, "INVALID_ARGUMENT", "Keep both areas inside the layer and canvas", "selection");
  area->x -= ox;
  area->y -= oy;
  return TRUE;
}

/* Interpolate associated colors, so replacing translucent pixels never
 * introduces a fringe from the hidden RGB of transparent pixels. */
static inline void
retouch_mix (gfloat *dst, const gfloat *src, gfloat amount)
{
  gfloat a = (1 - amount) * dst[3], b = amount * src[3];
  if (amount <= 0) return;
  if (amount >= 1)
    { memcpy (dst, src, 4 * sizeof (gfloat)); return; }
  for (gint c = 0; c < 3; c++)
    dst[c] = (a+b > 0) ? (a*dst[c] + b*src[c]) / (a+b) : 0;
  dst[3] = a+b;
}

static void
retouch_row (GeglBuffer *buffer, const Babl *format, gint x, gint y, gint w, gfloat *out)
{
  gegl_buffer_get (buffer, GEGL_RECTANGLE (x,y,w,1), 1, format, out,
                   GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
}

/* Work in the image's own transfer curve: routing linear samples through a
 * gamma transfer would distort tone math on read and write-back. */
static const Babl *
retouch_format (GimpImage *image, GeglBuffer *pixels)
{
  gboolean linear = gimp_babl_trc (gimp_image_get_precision (image)) == GIMP_TRC_LINEAR;
  return babl_format_with_space (linear ? "RGBA float" : "R'G'B'A float",
                                 gegl_buffer_get_format (pixels));
}

/* Half and float channels carry HDR light; clamping the adaptation shift to
 * [0,1] would destroy above-white and negative samples. Integer channels keep
 * the historical clamp. Alpha always stays bounded inside retouch_mix. */
static gboolean
retouch_hdr (GimpImage *image)
{
  GimpComponentType ctype = gimp_image_get_component_type (image);
  return ctype == GIMP_COMPONENT_TYPE_HALF || ctype == GIMP_COMPONENT_TYPE_FLOAT;
}

/* Estimate a per-channel tone correction on the outside of the actual
 * selection boundary. A defect inside the selection must not bias it. */
static void
patch_tone (GeglBuffer *pixels, GeglBuffer *mask, const Babl *format,
            GeglRectangle area, gint ox, gint oy, gint dx, gint dy,
            gdouble strength, gfloat *shift)
{
  gint w = area.width + 4;
  g_autofree gfloat *a = g_new (gfloat, 4*w);
  g_autofree gfloat *b = g_new (gfloat, 4*w);
  g_autofree gfloat *rows = g_new (gfloat, 3*w);
  gdouble sum[3] = { 0 }, weight = 0;
  for (gint j = -2; j <= area.height + 1; j++)
    {
      gint y = area.y + j;
      gfloat *next = rows + ((j+2)%3)*w;
      gfloat *mid = rows + ((j+4)%3)*w;
      gfloat *prev = rows + ((j+3)%3)*w;
      retouch_row (mask, babl_format ("Y float"), area.x+ox-2, y+oy, w, next);
      if (j < 0) continue;
      retouch_row (pixels, format, area.x-2, y-1, w, a);
      retouch_row (pixels, format, area.x-2+dx, y-1+dy, w, b);
      for (gint i = 1; i < w-1; i++)
        {
          gdouble edge = MAX (MAX (mid[i-1], mid[i+1]), MAX (prev[i], next[i])) - mid[i];
          if (edge <= 0) continue;
          edge *= a[4*i+3] * b[4*i+3];
          for (gint c = 0; c < 3; c++)
            sum[c] += edge * (a[4*i+c] - b[4*i+c]);
          weight += edge;
        }
    }
  if (weight > 0)
    for (gint c = 0; c < 3; c++) shift[c] = strength * sum[c] / weight;
}

static guint8 *
history_stroke (Request *r, GeglRectangle *area, gint ox, gint oy)
{
  JsonNode *node = json_object_get_member (r->args, "points");
  JsonArray *pts = node && JSON_NODE_HOLDS_ARRAY (node) ? json_node_get_array (node) : NULL;
  guint n = pts ? json_array_get_length (pts) : 0;
  gdouble size, hardness = 1;
  gsize length;
  guint passes;
  g_autofree guint16 *sum = NULL;
  guint8 *result;
  g_autofree GimpVector2 *path = NULL;
  gint x1 = area->width, y1 = area->height, x2 = 0, y2 = 0;
  if (! n || n > 4096 || ! get_number (r->args, "size", &size) || size < 1 || size > 1000 ||
      (json_object_has_member (r->args, "hardness") &&
       (! get_number (r->args, "hardness", &hardness) || hardness < 0 || hardness > 1)))
    return NULL;
  path = g_new (GimpVector2, n);
  for (guint i = 0; i < n; i++)
    {
      JsonNode *p = json_array_get_element (pts, i);
      if (! JSON_NODE_HOLDS_OBJECT (p) ||
          ! get_number (json_node_get_object (p), "x", &path[i].x) ||
          ! get_number (json_node_get_object (p), "y", &path[i].y) ||
          path[i].x < 0 || path[i].x >= gimp_image_get_width (r->doc->image) ||
          path[i].y < 0 || path[i].y >= gimp_image_get_height (r->doc->image)) return NULL;
      path[i].x += 0.5 - ox;
      path[i].y += 0.5 - oy;
      x1 = MIN (x1, floor (path[i].x - size/2 - 1));
      y1 = MIN (y1, floor (path[i].y - size/2 - 1));
      x2 = MAX (x2, ceil (path[i].x + size/2 + 1));
      y2 = MAX (y2, ceil (path[i].y + size/2 + 1));
    }
  area->x = MAX (0,x1);
  area->y = MAX (0,y1);
  area->width = MIN (area->width,x2) - area->x;
  area->height = MIN (area->height,y2) - area->y;
  length = (gsize) area->width * area->height;
  if (area->width <= 0 || area->height <= 0 || length > 64000000) return NULL;
  for (guint i = 0; i < n; i++)
    { path[i].x -= area->x; path[i].y -= area->y; }
  /* Nested outlines give the whole stroke one soft footprint. Crossing
   * back over a point in the same gesture does not build up opacity. */
  passes = 1 + MIN (15, (gint) (size * (1-hardness) / 2));
  sum = g_new0 (guint16, length);
  for (guint j = 0; j < passes; j++)
    {
      gdouble diameter = size * (1 - (1-hardness) * (j+0.5) / passes);
      g_autofree guint8 *dab = selection_stroke (path,n,area->width,area->height,1,diameter);
      if (! dab) return NULL;
      for (gsize i = 0; i < length; i++) sum[i] += dab[i];
    }
  result = g_new (guint8, length);
  for (gsize i = 0; i < length; i++) result[i] = (sum[i]+passes/2)/passes;
  return result;
}

static gboolean
retouch_command (Request *r)
{
  GimpLayer *layer = retouch_target (r);
  GimpItem *item = GIMP_ITEM (layer);
  GimpDrawable *drawable = GIMP_DRAWABLE (layer);
  GimpChannel *sel = gimp_image_get_mask (r->doc->image);
  GeglBuffer *mask = gimp_channel_is_empty (sel) ? NULL : gimp_drawable_get_buffer (GIMP_DRAWABLE (sel));
  GeglBuffer *pixels, *source;
  const Babl *format;
  const gchar *kind = get_string (r->args, "kind");
  gboolean patch = str_eq (kind, "patch"), restore = str_eq (kind, "restore");
  GeglRectangle area;
  gint ox, oy, dx = 0, dy = 0;
  gdouble opacity = 1, adaptation = 0.75;
  gfloat shift[3] = { 0 };
  g_autofree guint8 *stroke = NULL;
  g_autoptr (GeglBuffer) result = NULL;
  g_autofree gfloat *a = NULL, *b = NULL, *coverage = NULL;
  gboolean painted = FALSE, hdr;
  gint w;

  if (! layer) return FALSE;
  source = pixels = gimp_drawable_get_buffer (drawable);
  hdr = retouch_hdr (r->doc->image);
  format = retouch_format (r->doc->image, pixels);
  area = (GeglRectangle){ 0,0,gimp_item_get_width (item),gimp_item_get_height (item) };
  gimp_item_get_offset (item, &ox, &oy);
  if (json_object_has_member (r->args, "opacity") &&
      (! get_number (r->args, "opacity", &opacity) || opacity <= 0 || opacity > 1))
    return invalid (r, "opacity");
  if (patch)
    {
      if (! retouch_drag (r,item,&area,&dx,&dy)) return FALSE;
      if (json_object_has_member (r->args, "adaptation") &&
          (! get_number (r->args, "adaptation", &adaptation) || adaptation < 0 || adaptation > 1))
        return invalid (r, "adaptation");
      if (adaptation) patch_tone (pixels,mask,format,area,ox,oy,dx,dy,adaptation,shift);
    }
  else if (restore || str_eq (kind, "history"))
    {
      HistorySource *s = history_source_find (r->doc, get_string (r->args, "snapshotId"));
      if (! s) return fail (r, "INVALID_TARGET", "Choose a snapshot in History", "snapshotId");
      if (! restore && str_eq (get_string (r->args, "source"), "merged"))
        {
          GimpPickable *projection = GIMP_PICKABLE (gimp_image_get_projection (s->image));
          if (gimp_image_get_width (s->image) != gimp_image_get_width (r->doc->image) ||
              gimp_image_get_height (s->image) != gimp_image_get_height (r->doc->image))
            return fail (r, "INVALID_TARGET", "Canvas size changed. Open the snapshot as a copy.", "snapshotId");
          gimp_pickable_flush (projection);
          source = gimp_pickable_get_buffer (projection);
          dx = ox;
          dy = oy;
        }
      else
        {
          GimpLayer *from = g_hash_table_lookup (s->layers, GINT_TO_POINTER (gimp_item_get_id (item)));
          if (! from || gimp_item_get_width (GIMP_ITEM (from)) != area.width ||
              gimp_item_get_height (GIMP_ITEM (from)) != area.height)
            return fail (r, "INVALID_TARGET", "No matching layer size in this snapshot. Use Merged or open a copy.", "snapshotId");
          source = gimp_drawable_get_buffer (GIMP_DRAWABLE (from));
        }
      if (restore)
        {
          retouch_commit (drawable,source,&area,"Restore Layer from Snapshot");
          r->doc->revision++;
          return TRUE;
        }
      stroke = history_stroke (r,&area,ox,oy);
      if (! stroke) return invalid (r, "points");
    }
  else return invalid (r, "kind");

  result = gegl_buffer_dup (pixels);
  w = area.width;
  a = g_new (gfloat, 4*w);
  b = g_new (gfloat, 4*w);
  coverage = g_new (gfloat, w);
  for (gint j = 0; j < area.height; j++)
    {
      gint y = area.y + j;
      retouch_row (pixels,format,area.x,y,w,a);
      retouch_row (source,format,area.x+dx,y+dy,w,b);
      if (mask) retouch_row (mask,babl_format ("Y float"),area.x+ox,y+oy,w,coverage);
      for (gint i = 0; i < w; i++)
        {
          gfloat amount = opacity * (mask ? coverage[i] : 1) * (stroke ? stroke[j*w+i]/255.f : 1);
          if (amount <= 0) continue;
          if (patch && adaptation)
            for (gint c = 0; c < 3; c++)
              {
                gfloat v = b[4*i+c] + shift[c];
                b[4*i+c] = hdr ? v : CLAMP (v, 0, 1);
              }
          retouch_mix (a+4*i,b+4*i,amount);
          painted = TRUE;
        }
      gegl_buffer_set (result, GEGL_RECTANGLE (area.x,y,w,1),0,format,a,GEGL_AUTO_ROWSTRIDE);
    }
  if (! painted) return fail (r,"INVALID_ARGUMENT","Brush inside the active selection","points");
  retouch_commit (drawable,result,&area,patch ? "Patch" : "History Brush");
  r->doc->revision++;
  return TRUE;
}

/* Read from the original tiles for both passes, even where the moved
 * selection overlaps its old location. Only the repair is RGBA8. */
static gboolean
retouch_move (Request *r, GimpLayer *layer, const guint8 *repair)
{
  GimpImage *image = r->doc->image;
  GimpItem *item = GIMP_ITEM (layer);
  GimpDrawable *drawable = GIMP_DRAWABLE (layer);
  GimpChannel *sel = gimp_image_get_mask (image);
  GeglBuffer *pixels = gimp_drawable_get_buffer (drawable);
  GeglBuffer *mask = gimp_drawable_get_buffer (GIMP_DRAWABLE (sel));
  const Babl *fmt = retouch_format (image, pixels);
  const Babl *fish = babl_fish (babl_format ("R'G'B'A u8"), fmt);
  g_autoptr (GeglBuffer) result = NULL;
  g_autofree gfloat *a = NULL, *b = NULL, *coverage = NULL;
  GeglRectangle area, moved, bounds;
  gint ox, oy, dx = 0, dy = 0, w;
  const gchar *label = "Content-Aware Move";

  if (! retouch_drag (r,item,&area,&dx,&dy)) return FALSE;
  gimp_item_get_offset (item,&ox,&oy);
  moved = area;
  moved.x += dx;
  moved.y += dy;
  gegl_rectangle_bounding_box (&bounds,&area,&moved);
  w = area.width;
  a = g_new (gfloat,4*w);
  b = g_new (gfloat,4*w);
  coverage = g_new (gfloat,w);
  result = gegl_buffer_dup (pixels);
  for (gint pass = 0; pass < 2; pass++)
    for (gint j = 0; j < area.height; j++)
      {
        gint x = pass ? moved.x : area.x;
        gint y = (pass ? moved.y : area.y) + j;
        retouch_row (mask,babl_format ("Y float"),area.x+ox,area.y+oy+j,w,coverage);
        retouch_row (result,fmt,x,y,w,a);
        if (pass)
          retouch_row (pixels,fmt,area.x,area.y+j,w,b);
        else
          babl_process (fish,repair + 4*((gsize)y*gimp_item_get_width (item)+x),b,w);
        for (gint i = 0; i < w; i++)
          {
            if (pass)
              {
                /* Source-over, using the original alpha times selection. */
                gfloat alpha = b[4*i+3]*coverage[i];
                if (alpha <= 0) continue;
                b[4*i+3] = 1;
                retouch_mix (a+4*i,b+4*i,alpha);
              }
            else retouch_mix (a+4*i,b+4*i,coverage[i]);
          }
        gegl_buffer_set (result,GEGL_RECTANGLE (x,y,w,1),0,fmt,a,GEGL_AUTO_ROWSTRIDE);
      }
  gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_DRAWABLE_MOD,label);
  retouch_commit (drawable,result,&bounds,label);
  gimp_item_translate (GIMP_ITEM (sel),dx,dy,TRUE);
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}

/* The host plans seams using a small preview format. Gather native samples
 * by index instead of flattening the working color space or bit depth. */
static GeglBuffer *
retarget_pixels (GimpDrawable *drawable, const guint32 *map, GeglRectangle target)
{
  GeglBuffer *src = gimp_drawable_get_buffer (drawable);
  const Babl *format = gegl_buffer_get_format (src);
  gint stride = babl_format_get_bytes_per_pixel (format);
  gsize count = (gsize) gegl_buffer_get_width (src) * gegl_buffer_get_height (src);
  g_autofree guint8 *samples = g_try_malloc_n (count,stride);
  g_autofree guint8 *row = g_new (guint8,target.width*stride);
  GeglBuffer *dst;

  if (! samples) return NULL;
  dst = gegl_buffer_new (&target,format);
  gegl_buffer_get (src,NULL,1,format,samples,GEGL_AUTO_ROWSTRIDE,GEGL_ABYSS_NONE);
  for (gint y = 0; y < target.height; y++)
    {
      for (gint x = 0; x < target.width; x++)
        {
          guint32 index = GUINT32_FROM_LE (map[y*target.width+x]);
          if (index >= count)
            { g_object_unref (dst); return NULL; }
          memcpy (row+x*stride,samples+(gsize)index*stride,stride);
        }
      gegl_buffer_set (dst,GEGL_RECTANGLE (0,y,target.width,1),0,format,row,GEGL_AUTO_ROWSTRIDE);
    }
  return dst;
}

static gboolean
retarget_command (Request *r)
{
  GimpLayer *layer = retouch_target (r);
  GimpImage *image = r->doc->image;
  GimpItem *item = GIMP_ITEM (layer);
  GimpLayerMask *mask;
  const gchar *path = get_string (r->args,"path");
  const gchar *kind = get_string (r->args,"kind");
  const gchar *label = "Content-Aware Scale";
  g_autoptr (GMappedFile) file = NULL;
  g_autoptr (GeglBuffer) output = NULL, scaled_mask = NULL;
  const guint32 *map;
  gint64 w, h;
  gint ox, oy;
  gboolean resize = FALSE;
  GeglRectangle area;

  if (! layer) return FALSE;
  if (! path || ! g_path_is_absolute (path) ||
      ! (file = g_mapped_file_new (path,FALSE,NULL))) return invalid (r,"path");
  if (! get_int (r->args,"width",&w) || ! get_int (r->args,"height",&h) ||
      w < 1 || w > 32768 || h < 1 || h > 32768 || w*h > 32*1024*1024 ||
      (gint64) gimp_item_get_width (item)*gimp_item_get_height (item) > 32*1024*1024 ||
      g_mapped_file_get_length (file) != (gsize) w*h*4)
    return invalid (r,"width");
  if (str_eq (kind,"move"))
    {
      if (w != gimp_item_get_width (item) || h != gimp_item_get_height (item))
        return invalid (r,"width");
      return retouch_move (r,layer,(const guint8 *) g_mapped_file_get_contents (file));
    }
  if (! str_eq (kind,"scale")) return invalid (r,"kind");
  gimp_item_get_offset (item,&ox,&oy);
  if (json_object_has_member (r->args,"resizeCanvas") &&
      (! get_bool (r->args,"resizeCanvas",&resize) ||
       (resize && (ox || oy || gimp_item_get_width (item) != gimp_image_get_width (image) ||
                gimp_item_get_height (item) != gimp_image_get_height (image)))))
    return invalid (r,"resizeCanvas");
  mask = gimp_layer_get_mask (layer);
  if (gimp_item_is_position_locked (item,NULL) ||
      (mask && gimp_item_is_content_locked (GIMP_ITEM (mask),NULL)))
    return fail (r,"INVALID_TARGET","Unlock the layer position and mask to resize","layerId");
  area = (GeglRectangle){ 0,0,w,h };
  map = (const guint32 *) g_mapped_file_get_contents (file);
  output = retarget_pixels (GIMP_DRAWABLE (layer),map,area);
  if (mask) scaled_mask = retarget_pixels (GIMP_DRAWABLE (mask),map,area);
  if (! output || (mask && ! scaled_mask))
    return fail (r,"INVALID_ARGUMENT","Invalid seam map or insufficient memory","path");

  gimp_image_undo_group_start (image,GIMP_UNDO_GROUP_DRAWABLE_MOD,label);
  if (resize)
    {
      g_autoptr (JsonArray) old = document_list (image, NC_SLICES);
      if (json_array_get_length (old))
        {
          g_autoptr (JsonArray) slices =
            nc_web_retarget (old, gimp_image_get_width (image), gimp_image_get_height (image), w, h, map);
          document_store (image, NC_SLICES, slices, TRUE);
        }
      resize_previous_selection (r->doc, w, h, 0, 0);
      gimp_image_resize (image,gimp_get_user_context (image->gimp),w,h,0,0,NULL);
    }
  gimp_item_resize (item,gimp_get_user_context (image->gimp),
                    gimp_drawable_has_alpha (GIMP_DRAWABLE (layer)) ?
                    GIMP_FILL_TRANSPARENT : GIMP_FILL_BACKGROUND,w,h,0,0);
  retouch_commit (GIMP_DRAWABLE (layer),output,&area,label);
  if (mask) retouch_commit (GIMP_DRAWABLE (mask),scaled_mask,&area,label);
  gimp_image_undo_group_end (image);
  r->doc->revision++;
  return TRUE;
}
