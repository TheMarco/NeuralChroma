/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "config.h"

#include <errno.h>
#include <math.h>
#include <setjmp.h>
#include <stdio.h>
#include <string.h>
#include <cairo.h>
#include <gdk-pixbuf/gdk-pixbuf.h>
#include <gexiv2/gexiv2.h>
#include <glib/gstdio.h>
#include <jpeglib.h>
#include <tiffio.h>

#include "gimp_next_session.h"
#include "plug-ins/file-jpeg/jpeg-icc.h"
#include <gegl-metadatahash.h>
#include <gegl-plugin.h>

#ifdef G_OS_UNIX
#include <gio/gfiledescriptorbased.h>
#include <unistd.h>
#endif

#include "libgimpbase/gimpmetadata.h"
#include "libgimpcolor/gimpcolor.h"
#include "libgimpmath/gimpmath.h"
#include "core/gimp.h"
#include "core/gimp-data-factories.h"
#include "core/gimpbrush-header.h"
#include "core/gimpbrushgenerated.h"
#include "core/gimpbrush-private.h"
#include "core/gimpcurve.h"
#include "core/gimptempbuf.h"
#include "core/gimpcontainer.h"
#include "core/gimpcontext.h"
#include "core/gimpdrawable-filters.h"
#include "core/gimpdrawablefilter.h"
#include "core/gimpdynamics.h"
#include "core/gimpimage.h"
#include "core/gimpimage-color-profile.h"
#include "core/gimpimage-colormap.h"
#include "core/gimpimage-duplicate.h"
#include "core/gimpimage-merge.h"
#include "core/gimpimage-metadata.h"
#include "core/gimpimage-new.h"
#include "core/gimpimage-rotate.h"
#include "core/gimpimage-undo.h"
#include "core/gimpimage-undo-push.h"
#include "core/gimplayer.h"
#include "core/gimpgrouplayer.h"
#include "core/gimplayermask.h"
#include "core/gimplayer-new.h"
#include "core/gimplink.h"
#include "core/gimplinklayer.h"
#include "core/gimppaintinfo.h"
#include "core/gimppalette.h"
#include "core/gimpparamspecs.h"
#include "core/gimppickable.h"
#include "core/gimpprojectable.h"
#include "file/file-open.h"
#include "gegl/gimp-gegl.h"
#include "gegl/gimp-gegl-utils.h"
#include "paint/gimpclone.h"
#include "paint/gimpcloneoptions.h"
#include "paint/gimpdodgeburn.h"
#include "paint/gimpdodgeburnoptions.h"
#include "paint/gimperaser.h"
#include "paint/gimpheal.h"
#include "paint/gimppaintbrush.h"
#include "paint/gimppaintoptions.h"
#include "paint/gimppencil.h"
#include "paint/gimpsmudge.h"
#include "paint/gimpsmudgeoptions.h"
#include "pdb/gimppdb.h"
#include "plug-in/gimppluginmanager.h"
#include "plug-in/gimppluginprocedure.h"
#include "xcf/xcf.h"
#include "xcf/xcf-private.h"
#include "xcf/xcf-save.h"
#include "gimp-log.h"

struct _GimpNextSession
{
  Gimp      *gimp;
  GPtrArray *warnings;
  gchar     *previous_dir;
  gboolean   isolated;
};

struct _GimpNextOpacity
{
  GimpLayer *layer;
  gdouble    baseline;
};

struct _GimpNextPaint
{
  GimpPaintCore    *core;
  GimpPaintOptions *options;
  GList            *drawables;
  guint32           time;
  GimpTempBuf      *textured;
  GimpNextPaintExtra texture;
  gdouble           diameter;
};

G_DEFINE_QUARK (gimp-next-error-quark, gimp_next_error)

/* A fill's own content lock protects the generated pixels. Its mask
 * remains independently editable, subject to mask and ancestor locks. */
gboolean
gimp_next_mask_locked (GimpLayer *layer)
{
  GimpLayerMask *mask = gimp_layer_get_mask (layer);

  if (mask && gimp_item_get_lock_content (GIMP_ITEM (mask))) return TRUE;
  if (GIMP_IS_GROUP_LAYER (layer) || gimp_item_parasite_find (GIMP_ITEM (layer), NC_FILL_META))
    {
      GimpLayer *p = GIMP_IS_GROUP_LAYER (layer) ? layer : gimp_layer_get_parent (layer);
      for (; p; p = gimp_layer_get_parent (p))
        if (gimp_item_get_lock_content (GIMP_ITEM (p))) return TRUE;
      return FALSE;
    }
  return gimp_item_is_content_locked (GIMP_ITEM (layer), NULL);
}

gboolean
gimp_next_target_locked (GimpItem *item)
{
  if (GIMP_IS_LAYER_MASK (item))
    {
      GimpLayer *layer = gimp_layer_mask_get_layer (GIMP_LAYER_MASK (item));
      if (layer) return gimp_next_mask_locked (layer);
    }
  return gimp_item_is_content_locked (item, NULL) || gimp_item_get_lock_content (item);
}

static void
ignore_status (const gchar *text1,
               const gchar *text2,
               gdouble      percentage)
{
}

static void
capture_message (Gimp                *gimp,
                 GObject             *handler,
                 GimpMessageSeverity  severity,
                 const gchar         *domain,
                 const gchar         *message)
{
  GimpNextSession *session = g_object_get_data (G_OBJECT (gimp), "next-session");

  if (severity != GIMP_MESSAGE_INFO)
    g_ptr_array_add (session->warnings, g_strdup (message));
}

/* GimpLink uses file_open_image(), including during XCF load. Register an
 * internal file procedure just like the native XCF loader so the original
 * pixels are available before XCF applies the retained transform.
 */
static GimpValueArray *
load_raster (GimpProcedure        *procedure,
             Gimp                 *gimp,
             GimpContext          *context,
             GimpProgress         *progress,
             const GimpValueArray *args,
             GError              **error)
{
  GimpNextSession *session = g_object_get_data (G_OBJECT (gimp), "next-session");
  GFile           *file = g_value_get_object (gimp_value_array_index (args, 1));
  const gchar     *path = g_file_peek_path (file);
  GimpImage       *image = path ? gimp_next_import_image (session, path, error) : NULL;
  GimpValueArray  *result;

  result = gimp_procedure_get_return_values (procedure, image != NULL, error ? *error : NULL);
  if (image)
    g_value_set_object (gimp_value_array_index (result, 1), image);
  return result;
}

static void
register_raster_loader (Gimp *gimp)
{
  g_autoptr (GFile)    file = g_file_new_for_path ("gimp-next-raster-load");
  GimpProcedure       *procedure = gimp_plug_in_procedure_new (GIMP_PDB_PROC_TYPE_PLUGIN, file);
  GimpPlugInProcedure *proc = GIMP_PLUG_IN_PROCEDURE (procedure);

  procedure->proc_type = GIMP_PDB_PROC_TYPE_INTERNAL;
  procedure->marshal_func = load_raster;
  proc->menu_label = g_strdup ("Linked raster image");
  gimp_object_set_static_name (GIMP_OBJECT (procedure), "gimp-next-raster-load");
  gimp_plug_in_procedure_set_file_proc (proc, "png,jpg,jpeg,webp,tif,tiff,hdr", NULL, "", NULL);
  gimp_procedure_add_argument (procedure,
                               gimp_param_spec_enum ("run-mode", "Run mode", "Run mode",
                                                     GIMP_TYPE_RUN_MODE, GIMP_RUN_NONINTERACTIVE,
                                                     GIMP_PARAM_READWRITE));
  gimp_procedure_add_argument (procedure,
                               g_param_spec_object ("file", "File", "Source image",
                                                    G_TYPE_FILE, GIMP_PARAM_READWRITE));
  gimp_procedure_add_return_value (procedure,
                                   gimp_param_spec_image ("image", "Image", "Imported image",
                                                          FALSE, GIMP_PARAM_READWRITE));
  gimp_plug_in_manager_add_procedure (gimp->plug_in_manager, proc);
  g_object_unref (procedure);
}

/* GEGL 0.4.72's noise-reduction updates its neighborhood in place. The
 * result depends on where processing starts. Request complete blocks from
 * the graph, then run the native filter on exactly the same blocks whether
 * GEGL asks for one damaged tile, a preview, or the entire image. */
#define DENOISE_BLOCK_SIZE 256

static gboolean (* native_denoise) (GeglOperation *, GeglBuffer *, GeglBuffer *,
                                    const GeglRectangle *, gint);

static GeglRectangle
denoise_region (GeglOperation       *operation,
                const GeglRectangle *roi)
{
  const GeglRectangle *source = gegl_operation_source_get_bounding_box (operation, "input");
  GeglRectangle        block = { 0, 0, DENOISE_BLOCK_SIZE, DENOISE_BLOCK_SIZE };
  GeglRectangle        region;

  gegl_rectangle_align (&region, roi, &block, GEGL_RECTANGLE_ALIGNMENT_SUPERSET);
  if (source)
    gegl_rectangle_intersect (&region, &region, source);
  return region;
}

static gboolean
denoise_blocks (GeglOperation       *operation,
                GeglBuffer          *source,
                GeglBuffer          *output,
                const GeglRectangle *roi,
                gint                 level)
{
  GeglRectangle block = { 0, 0, DENOISE_BLOCK_SIZE, DENOISE_BLOCK_SIZE };
  GeglRectangle grid;

  gegl_rectangle_align (&grid, roi, &block, GEGL_RECTANGLE_ALIGNMENT_SUPERSET);
  for (block.y = grid.y; block.y < grid.y + grid.height; block.y += block.height)
    for (block.x = grid.x; block.x < grid.x + grid.width; block.x += block.width)
      {
        GeglRectangle part;

        if (gegl_rectangle_intersect (&part, roi, &block) &&
            ! native_denoise (operation, source, output, &part, level))
          return FALSE;
      }
  return TRUE;
}

static void
configure_denoise (const gchar *name)
{
  g_autoptr (GeglNode) node = NULL;
  GeglOperation       *operation;
  GeglOperationClass  *klass;

  if (! gegl_has_operation (name))
    return;
  node = gegl_node_new ();
  gegl_node_set (node, "operation", name, NULL);
  operation = gegl_node_get_gegl_operation (node);
  if (! GEGL_IS_OPERATION_FILTER (operation))
    return;

  /* Configure only the two affected operation classes during startup,
   * before any previews or XCF graphs are evaluated. */
  klass = GEGL_OPERATION_GET_CLASS (operation);
  klass->threaded = FALSE;
  if (g_str_equal (name, "gegl:noise-reduction"))
    {
      GeglOperationFilterClass *filter = GEGL_OPERATION_FILTER_GET_CLASS (operation);

      if (filter->process && filter->process != denoise_blocks)
        {
          native_denoise = filter->process;
          klass->get_cached_region = denoise_region;
          filter->process = denoise_blocks;
        }
    }
}

GimpNextSession *
gimp_next_session_new (const gchar  *temp_gimpdir,
                       GError      **error)
{
  GimpNextSession *session;
  Gimp            *gimp;
  GError          *warning = NULL;

  session = g_new0 (GimpNextSession, 1);
  if (temp_gimpdir)
    {
      gchar *path = g_canonicalize_filename (temp_gimpdir, NULL);

      session->previous_dir = g_strdup (g_getenv ("GIMP3_DIRECTORY"));
      if (g_mkdir_with_parents (path, 0700) < 0 ||
          ! g_setenv ("GIMP3_DIRECTORY", path, TRUE))
        {
          g_set_error (error, G_FILE_ERROR, g_file_error_from_errno (errno),
                       "Cannot isolate GIMP in %s: %s", path, g_strerror (errno));
          g_free (path);
          g_free (session->previous_dir);
          g_free (session);
          return NULL;
        }
      g_free (path);
      session->isolated = TRUE;
    }

  gimp_log_init ();
  g_object_set (gegl_config (), "use-opencl", FALSE,
                "mipmap-rendering", FALSE,
                "application-license", "GPL3", NULL);
  gegl_init (NULL, NULL);

  /* Skip external brushes etc., but load fonts for the XCF text layer.
   * console_messages must be FALSE for gimp_show_message() to call us.
   */
  gimp = gimp_new ("GIMP-next", NULL, NULL, FALSE, TRUE, FALSE, TRUE,
                   FALSE, TRUE, FALSE, FALSE, FALSE,
                   GIMP_STACK_TRACE_NEVER, GIMP_PDB_COMPAT_OFF);
  session->gimp = gimp;
  session->warnings = g_ptr_array_new_with_free_func (g_free);
  g_object_set_data (G_OBJECT (gimp), "next-session", session);
  gimp->gui.show_message = capture_message;

  gimp_load_config (gimp, NULL, NULL);
  g_object_set (gimp->config, "use-opencl", FALSE, NULL);
  gimp_gegl_init (gimp);
  configure_denoise ("gegl:noise-reduction");
  configure_denoise ("gegl:median-blur");
  gimp_initialize (gimp, ignore_status);
  register_raster_loader (gimp);
  gimp_restore (gimp, ignore_status, &warning);
  if (warning)
    {
      g_ptr_array_add (session->warnings, g_strdup (warning->message));
      g_error_free (warning);
    }
  if (! gimp_data_factories_wait (gimp))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                           "GIMP data factories did not finish loading");
      gimp_next_session_free (session);
      return NULL;
    }

  return session;
}

void
gimp_next_session_free (GimpNextSession *session)
{
  gimp_exit (session->gimp, TRUE);
  gimp_gegl_exit (session->gimp);
  g_object_unref (session->gimp);
  gegl_exit ();
  g_ptr_array_unref (session->warnings);

  if (session->isolated)
    {
      if (session->previous_dir)
        g_setenv ("GIMP3_DIRECTORY", session->previous_dir, TRUE);
      else
        g_unsetenv ("GIMP3_DIRECTORY");
      g_free (session->previous_dir);
    }
  g_free (session);
}

Gimp *
gimp_next_session_get_gimp (GimpNextSession *session)
{
  return session ? session->gimp : NULL;
}

gint
gimp_next_session_get_image_count (GimpNextSession *session)
{
  return gimp_container_get_n_children (session->gimp->images);
}

void
gimp_next_session_clear_warnings (GimpNextSession *session)
{
  g_ptr_array_set_size (session->warnings, 0);
}

guint
gimp_next_session_get_warning_count (GimpNextSession *session)
{
  return session->warnings->len;
}

const gchar *
gimp_next_session_get_warning (GimpNextSession *session,
                               guint            index)
{
  if (index >= session->warnings->len)
    return NULL;
  return g_ptr_array_index (session->warnings, index);
}

static GimpPlugInProcedure *
xcf_procedure (Gimp         *gimp,
               const gchar  *name,
               GError      **error)
{
  GimpProcedure *proc = gimp_pdb_lookup_procedure (gimp->pdb, name);

  if (! GIMP_IS_PLUG_IN_PROCEDURE (proc))
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                   "Missing XCF procedure: %s", name);
      return NULL;
    }
  return GIMP_PLUG_IN_PROCEDURE (proc);
}

GimpLayer *
gimp_next_new_layer (GimpImage   *image,
                     const gchar *name,
                     const gchar *fill)
{
  GimpLayer *layer;

  layer = gimp_layer_new (image, gimp_image_get_width (image), gimp_image_get_height (image),
                          gimp_image_get_layer_format (image, TRUE), name, 1.0,
                          gimp_image_get_default_new_layer_mode (image));
  /* Fill before insertion so the add undo owns the complete layer. */
  if (layer && ! g_str_equal (fill, "transparent"))
    {
      GeglColor *color = gegl_color_new (fill);

      gegl_buffer_set_color (gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)), NULL, color);
      g_object_unref (color);
    }
  return layer;
}

/* Detaching a layer during undo drops its live filters. Record their
 * additions after the layer so redo reattaches them in stack order.
 */
void
gimp_next_push_duplicated_filters (GimpImage *image,
                                   GimpLayer *layer)
{
  GimpDrawable  *drawable = GIMP_DRAWABLE (layer);
  GimpContainer *filters = gimp_drawable_get_filters (drawable);
  GimpContainer *children = gimp_viewable_get_children (GIMP_VIEWABLE (layer));
  gint           i;

  for (i = 0; i < gimp_container_get_n_children (filters); i++)
    {
      GimpObject *object = gimp_container_get_child_by_index (filters, i);

      if (GIMP_IS_DRAWABLE_FILTER (object) &&
          ! gimp_drawable_filter_get_temporary (GIMP_DRAWABLE_FILTER (object)))
        gimp_image_undo_push_filter_add (image, NULL, drawable, GIMP_DRAWABLE_FILTER (object));
    }
  for (i = 0; children && i < gimp_container_get_n_children (children); i++)
    gimp_next_push_duplicated_filters (image, GIMP_LAYER (gimp_container_get_child_by_index (children, i)));
}

GimpLayer *
gimp_next_duplicate_layer (GimpLayer *original)
{
  GimpItem  *item = GIMP_ITEM (original);
  GimpImage *image = gimp_item_get_image (item);
  GimpLayer *copy;

  copy = GIMP_LAYER (gimp_item_duplicate (item, G_TYPE_FROM_INSTANCE (original)));
  if (! copy)
    return NULL;

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Duplicate layer");
  if (gimp_image_add_layer (image, copy, gimp_layer_get_parent (original),
                            gimp_item_get_index (item), TRUE))
    {
      gimp_drawable_enable_resize_undo (GIMP_DRAWABLE (copy));
      gimp_next_push_duplicated_filters (image, copy);
    }
  else
    g_clear_object (&copy);
  gimp_image_undo_group_end (image);
  return copy;
}

GimpImage *
gimp_next_create_image (GimpNextSession *session,
                        gint             width,
                        gint             height,
                        GimpPrecision    precision,
                        gdouble          resolution_x,
                        gdouble          resolution_y,
                        const gchar     *background)
{
  GimpImage *image;
  GimpLayer *layer;

  image = gimp_create_image (session->gimp, width, height, GIMP_RGB, precision, FALSE);
  if (! image)
    return NULL;

  /* Setting resolution pushes undo even on a brand new image. */
  gimp_image_undo_disable (image);
  gimp_image_set_resolution (image, resolution_x, resolution_y);
  layer = gimp_next_new_layer (image, "Background", background);
  if (! layer || ! gimp_image_add_layer (image, layer, NULL, 0, FALSE))
    {
      g_clear_object (&layer);
      g_object_unref (image);
      return NULL;
    }
  gimp_image_undo_enable (image);
  gimp_image_clean_all (image);
  return image;
}

/* In 3.2.8 xcf_load_file_equal() dereferences a NULL GFileInfo during
 * circular-reference checking if a linked file is missing. In that case
 * only, present a read-only view of the XCF with "." in place of each
 * missing pathname. This exists but isn't a loadable image, so XCF reads
 * its stored raster. Rebind the broken native link by tattoo afterwards.
 * Never create placeholders in the user's filesystem.
 */
typedef struct
{
  GimpTattoo    tattoo;
  const gchar  *path;
  const guchar *transform;
} MissingLink;

static guint32
read_be32 (const guchar *p)
{
  guint32 value;

  memcpy (&value, p, sizeof (value));
  return GUINT32_FROM_BE (value);
}

static GInputStream *
missing_link_stream (GMappedFile *map,
                     GFile       *parent,
                     GArray      *missing)
{
  const guchar *data = (const guchar *) g_mapped_file_get_contents (map);
  gsize         size = g_mapped_file_get_length (map);
  gsize         table = 14 + 4 * 4;
  gsize         start = 0;
  g_autoptr (GInputStream) stream = NULL;

  /* Link layers first appeared in XCF v25. Skip the image property list
   * to the 64-bit layer offsets. Only inspect bounded property headers.
   */
  if (size < table)
    return NULL;
  while (size - table >= 8)
    {
      guint32 type = read_be32 (data + table);
      guint32 length = read_be32 (data + table + 4);

      table += 8;
      if (type == PROP_END)
        break;
      if (length > size - table)
        return NULL;
      table += length;
    }
  while (size - table >= 8)
    {
      MissingLink record = { 0 };
      guint64     offset;
      gsize       pos;
      guint32     name_len;

      memcpy (&offset, data + table, 8);
      table += 8;
      pos = GUINT64_FROM_BE (offset);
      if (! pos || pos > size - 16 || pos < table || pos < start)
        break;
      name_len = read_be32 (data + pos + 12);
      pos += 16;
      if (name_len > size - pos)
        break;
      pos += name_len;
      while (size - pos >= 8)
        {
          guint32 type = read_be32 (data + pos);
          gsize   length = read_be32 (data + pos + 4);

          pos += 8;
          if (type == PROP_END || length > size - pos)
            break;
          if (type == PROP_TATTOO && length == 4)
            record.tattoo = read_be32 (data + pos);
          else if (type == PROP_TRANSFORM && length == 48)
            record.transform = data + pos;
          else if (type == PROP_LINK_LAYER && length >= 14)
            {
              guint32      n = read_be32 (data + pos + 4);
              const gchar *path = (const gchar *) data + pos + 8;

              /* xcf_save_prop() excludes the string length word from
               * this property's declared size.
               */
              if (n < 2 || n > size - pos - 8 || path[n - 1] || length != (gsize) n + 12)
                break;
              length = 16 + (gsize) n;
              if (length > size - pos)
                break;
              if (g_utf8_validate (path, n - 1, NULL))
                {
                  g_autoptr (GFile) asset = g_file_resolve_relative_path (parent, path);

                  if (! g_file_query_exists (asset, NULL))
                    record.path = path;
                }
            }
          pos += length;
        }
      if (record.path && record.tattoo)
        {
          gsize where = (const guchar *) record.path - data;

          if (! stream)
            stream = g_memory_input_stream_new ();
          g_memory_input_stream_add_data (G_MEMORY_INPUT_STREAM (stream),
                                          data + start, where - start, NULL);
          g_memory_input_stream_add_data (G_MEMORY_INPUT_STREAM (stream), ".", 2, NULL);
          start = where + 2;
          g_array_append_val (missing, record);
        }
    }
  if (stream)
    g_memory_input_stream_add_data (G_MEMORY_INPUT_STREAM (stream), data + start, size - start, NULL);
  return g_steal_pointer (&stream);
}

/* XCF stores the matrix as floats. An almost-integral transformed edge
 * (e.g. 40 * 0.200000003) can grow by one pixel under RESIZE_ADJUST.
 * Recover exact pixel-aligned scales only if they round-trip to the
 * identical stored floats, including both translations.
 */
static gboolean
align_link_scale (GimpLink    *link,
                  GimpMatrix3 *matrix,
                  gint         x,
                  gint         y)
{
  gint     size[2], origin[2] = { x, y };
  gboolean changed = FALSE;
  gint     i;

  if (matrix->coeff[0][1] || matrix->coeff[1][0] || matrix->coeff[2][0] ||
      matrix->coeff[2][1] || matrix->coeff[2][2] != 1)
    return FALSE;
  gimp_link_get_size (link, &size[0], &size[1]);
  for (i = 0; i < 2; i++)
    {
      gdouble *row = matrix->coeff[i];
      gdouble  scale, translation;

      if (size[i] <= 0 || row[i] <= 0)
        continue;
      scale = round (row[i] * size[i]) / size[i];
      translation = round (row[2] + origin[i] * scale) - origin[i] * scale;
      if (scale != row[i] && (gfloat) scale == row[i] && (gfloat) translation == row[2])
        {
          row[i] = scale;
          row[2] = translation;
          changed = TRUE;
        }
    }
  return changed;
}

static void
restore_missing_link (GimpImage   *image,
                      GFile       *parent,
                      MissingLink *record)
{
  GimpLayer        *layer = gimp_image_get_layer_by_tattoo (image, record->tattoo);
  g_autoptr (GFile) asset = g_file_resolve_relative_path (parent, record->path);
  GimpLink         *link;
  gint              width, height;

  if (! GIMP_IS_LINK_LAYER (layer))
    return;
  link = gimp_link_layer_get_link (GIMP_LINK_LAYER (layer));
  gimp_link_get_size (link, &width, &height);
  gimp_link_set_file (link, asset, width, height, FALSE, NULL, NULL);
  if (record->transform)
    {
      const guchar  *p = record->transform;
      GimpMatrix3    matrix;
      gint           i;
      GeglRectangle  bounds = { 0 };
      GimpDrawable  *drawable = GIMP_DRAWABLE (layer);
      GeglBuffer    *backup;

      for (i = 0; i < 9; i++)
        {
          guint32 bits = read_be32 (p + 12 + i * 4);
          gfloat  value;

          memcpy (&value, &bits, 4);
          matrix.coeff[i / 3][i % 3] = value;
        }
      /* Only restore the adapter's scale/translation matrices. The XCF
       * backup already has the transform baked into it. Keep that exact
       * buffer while restoring the retained state for Repair and Save.
       */
      if (! (matrix.coeff[0][0] >= 0.05 && matrix.coeff[0][0] <= 10 &&
             matrix.coeff[1][1] >= 0.05 && matrix.coeff[1][1] <= 10 &&
             fabs (matrix.coeff[0][2]) <= GIMP_MAX_IMAGE_SIZE &&
             fabs (matrix.coeff[1][2]) <= GIMP_MAX_IMAGE_SIZE) ||
          matrix.coeff[0][1] || matrix.coeff[1][0] || matrix.coeff[2][0] ||
          matrix.coeff[2][1] || matrix.coeff[2][2] != 1)
        return;
      align_link_scale (link, &matrix, (gint32) read_be32 (p), (gint32) read_be32 (p + 4));
      backup = g_object_ref (gimp_drawable_get_buffer (drawable));
      gimp_item_get_offset (GIMP_ITEM (layer), &bounds.x, &bounds.y);
      gimp_item_set_offset (GIMP_ITEM (layer), (gint32) read_be32 (p), (gint32) read_be32 (p + 4));
      gimp_link_layer_set_transform (GIMP_LINK_LAYER (layer), &matrix, GIMP_INTERPOLATION_CUBIC, FALSE);
      gimp_drawable_set_buffer_full (drawable, FALSE, NULL, backup, &bounds, TRUE);
      g_object_unref (backup);
    }
}

/* XCF and native filter undo temporarily store masks in ordinary channels.
 * In 8-bit non-linear images those channels are tagged Y' even though the
 * stored bytes are already linear coverage. Relabel the shared buffer in
 * place so attached applicators see the correct values too. */
void
gimp_next_restore_mask_coverage (GimpDrawable *mask)
{
  if (mask && gimp_drawable_get_format (mask) == babl_format ("Y' u8"))
    gegl_buffer_set_format (gimp_drawable_get_buffer (mask), babl_format ("Y u8"));
}

static void
restore_xcf_mask_coverage (GimpImage *image)
{
  GList *layers = gimp_image_get_layer_list (image);

  gimp_next_restore_mask_coverage (GIMP_DRAWABLE (gimp_image_get_mask (image)));
  for (GList *it = layers; it; it = it->next)
    {
      GimpContainer *filters = gimp_drawable_get_filters (it->data);

      for (gint i = 0; i < gimp_container_get_n_children (filters); i++)
        {
          GimpObject *item = gimp_container_get_child_by_index (filters, i);

          if (GIMP_IS_DRAWABLE_FILTER (item))
            {
              GimpDrawableFilterMask *mask = gimp_drawable_filter_get_mask (GIMP_DRAWABLE_FILTER (item));

              gimp_next_restore_mask_coverage (GIMP_DRAWABLE (mask));
            }
        }
    }
  g_list_free (layers);
}

/* XCF loads its palette before the profile parasite. Bind its original
 * RGB bytes to the final working space, keeping all pixel indices intact.
 * This is also needed when a profile assignment is replayed. */
void
gimp_next_restore_colormap (GimpImage    *image,
                            const guchar *colors,
                            gint          count)
{
  GList *layers;

  if (! colors || ! count || gimp_image_get_base_type (image) != GIMP_INDEXED)
    return;
  gimp_image_colormap_update_formats (image);
  _gimp_image_set_colormap (image, colors, count, FALSE);
  layers = gimp_image_get_layer_list (image);
  for (GList *it = layers; it; it = it->next)
    if (! gimp_viewable_get_children (it->data))
      gimp_layer_fix_format_space (it->data, TRUE, FALSE);
  g_list_free (layers);
}

/* GIMP 3.2.8's loader replaces each proofing parasite as it applies
 * its value, then tries to remove the original. Defer valid settings
 * until loading has finished so they also survive the next save. */
static void
load_xcf_color_setting (GimpImage   *image,
                        const gchar *name,
                        gpointer     data)
{
  const GimpParasite *parasite;
  const guchar       *value;
  guint32             size;
  gboolean            intent = g_str_equal (name, "image-simulation-intent");

  /* If the profile precedes the palette, avoid rounding through the
   * default sRGB restriction as the loader appends each entry. */
  if (g_str_equal (name, GIMP_ICC_PROFILE_PARASITE_NAME) &&
      gimp_image_get_base_type (image) == GIMP_INDEXED)
    {
      GimpPalette *palette = gimp_image_get_colormap_palette (image);

      if (palette && ! gimp_palette_get_n_colors (palette))
        gimp_palette_restrict_format (palette, gimp_image_get_format (
          image, GIMP_RGB, gimp_image_get_precision (image), FALSE,
          gimp_image_get_layer_space (image)), FALSE);
      return;
    }
  if (! intent && ! g_str_equal (name, "image-simulation-bpc"))
    return;
  parasite = gimp_image_parasite_find (image, name);
  if (! parasite)
    return;
  value = gimp_parasite_get_data (parasite, &size);
  if (! value || size != 1 || (intent && *value > GIMP_COLOR_RENDERING_INTENT_ABSOLUTE_COLORIMETRIC))
    return;
  g_object_set_data (G_OBJECT (image), intent ? "nc-xcf-intent" : "nc-xcf-bpc",
                     GINT_TO_POINTER (*value + 1));
  gimp_image_parasite_detach (image, name, FALSE);
}

GimpImage *
gimp_next_open_xcf (GimpNextSession  *session,
                    const gchar      *path,
                    GError          **error)
{
  Gimp                    *gimp = session->gimp;
  GimpPlugInProcedure     *proc = xcf_procedure (gimp, "gimp-xcf-load", error);
  GimpPDBStatusType        status = GIMP_PDB_EXECUTION_ERROR;
  g_autoptr (GFile)        file = g_file_new_for_path (path);
  g_autoptr (GFile)        parent = g_file_get_parent (file);
  g_autoptr (GMappedFile)  map = g_mapped_file_new (path, FALSE, NULL);
  g_autoptr (GArray)       missing = NULL;
  g_autoptr (GInputStream) stream = NULL;
  GimpImage               *image;
  GQuark                   proof_handler;

  if (! proc)
    return NULL;

  if (map && parent && g_mapped_file_get_length (map) >= 14 &&
      (! memcmp (g_mapped_file_get_contents (map), "gimp xcf v025", 14) ||
       ! memcmp (g_mapped_file_get_contents (map), "gimp xcf v026", 14)))
    {
      missing = g_array_new (FALSE, FALSE, sizeof (MissingLink));
      stream = missing_link_stream (map, parent, missing);
    }
  proof_handler = gimp_container_add_handler (gimp->images, "parasite-attached",
                                              G_CALLBACK (load_xcf_color_setting), NULL);
  if (stream)
    /* The header scan probes each asset with a shared error location.
     * A directory has no loader, so allow that lookup to fail without
     * leaving a stale error for the next link. Check the image below.
     */
    image = xcf_load_stream (gimp, stream, file, NULL, NULL);
  else
    image = file_open_image (gimp, gimp_get_user_context (gimp), NULL, file,
                             0, 0, FALSE, FALSE, proc, GIMP_RUN_NONINTERACTIVE,
                             NULL, &status, NULL, error);
  gimp_container_remove_handler (gimp->images, proof_handler);

  if (image)
    {
      gint intent = GPOINTER_TO_INT (g_object_steal_data (G_OBJECT (image), "nc-xcf-intent"));
      gint bpc = GPOINTER_TO_INT (g_object_steal_data (G_OBJECT (image), "nc-xcf-bpc"));

      if (intent)
        gimp_image_set_simulation_intent (image, intent - 1);
      if (bpc)
        gimp_image_set_simulation_bpc (image, bpc > 1);
    }

  if (image && gimp_image_get_precision (image) == GIMP_PRECISION_U8_NON_LINEAR)
    restore_xcf_mask_coverage (image);
  if (image && gimp_image_get_base_type (image) == GIMP_INDEXED &&
      gimp_image_get_color_profile (image))
    {
      gint               count = 0;
      g_autofree guchar *colors = _gimp_image_get_colormap (image, &count);

      gimp_next_restore_colormap (image, colors, count);
    }
  if (image && missing)
    {
      GList *layers = gimp_image_get_layer_list (image);
      GList *iter;
      guint  i;

      gimp_image_undo_disable (image);
      for (i = 0; i < missing->len; i++)
        restore_missing_link (image, parent, &g_array_index (missing, MissingLink, i));
      for (iter = layers; iter; iter = iter->next)
        if (GIMP_IS_LINK_LAYER (iter->data))
          {
            GimpLinkLayer         *layer = iter->data;
            GimpLink              *link = gimp_link_layer_get_link (layer);
            GimpMatrix3            matrix;
            GimpInterpolationType  interpolation;
            gint                   x, y;

            if (gimp_link_layer_is_monitored (layer) && ! gimp_link_is_broken (link) &&
                gimp_link_layer_get_transform (layer, &matrix, &x, &y, &interpolation) &&
                align_link_scale (link, &matrix, x, y))
              gimp_link_layer_set_transform (layer, &matrix, interpolation, FALSE);
          }
      g_list_free (layers);
      gimp_image_undo_enable (image);
      if (stream)
        gimp_image_set_load_proc (image, proc);
      gimp_image_clean_all (image);
    }
  if (! image && error && ! *error)
    g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                 "Opening %s failed (status %d)", path, status);
  return image;
}

/* Skip length-delimited segments, including any embedded EXIF thumbnails.
 * EOI terminates the image, but a motion photo may append a video after it.
 */
static gboolean
jpeg_has_eoi (const guchar *data,
              gsize         size,
              gboolean     *has_icc)
{
  gsize pos = 2;
  gboolean header = TRUE;

  if (size < 4 || data[0] != 0xff || data[1] != 0xd8)
    return FALSE;
  while (pos < size)
    {
      guchar marker;
      gsize  len;

      if (data[pos++] != 0xff)
        continue;
      while (pos < size && data[pos] == 0xff)
        pos++;
      if (pos == size)
        break;
      marker = data[pos++];
      if (marker == 0xd9)
        return TRUE;
      if (marker == 0 || marker == 1 || (marker >= 0xd0 && marker <= 0xd7))
        continue;
      if (size - pos < 2)
        break;
      len = ((gsize) data[pos] << 8) | data[pos + 1];
      if (len < 2 || len > size - pos)
        break;
      if (marker == 0xda)
        header = FALSE;
      if (has_icc && header && marker == 0xe2 && len >= 14 &&
          ! memcmp (data + pos + 2, "ICC_PROFILE\0", 12))
        *has_icc = TRUE;
      pos += len;
    }
  return FALSE;
}

static guint8 * extract_raster_icc (const guchar *data,
                                    gsize         size,
                                    const gchar  *format,
                                    gboolean     *has_icc,
                                    gsize        *out_len);

/* Metadata writers can put the TIFF directory before the pixels. It can
 * be fully readable after a short write, even when a strip ends past EOF.
 * Verify only the staged output. No pixel decode is needed. */
static gboolean
complete_tiff_pixels (GFile               *file,
                      gsize                size,
                      const GeglRectangle *expected)
{
  TIFF     *tif = TIFFOpen (g_file_peek_path (file), "r");
  gboolean  tiled;
  gboolean  valid;
  uint32_t  width, height, count;
  uint64_t *offsets, *lengths;

  if (! tif)
    return FALSE;
  tiled = TIFFIsTiled (tif);
  count = tiled ? TIFFNumberOfTiles (tif) : TIFFNumberOfStrips (tif);
  valid = count > 0 &&
          TIFFGetField (tif, TIFFTAG_IMAGEWIDTH, &width) &&
          TIFFGetField (tif, TIFFTAG_IMAGELENGTH, &height) &&
          width == (uint32_t) expected->width && height == (uint32_t) expected->height &&
          TIFFGetField (tif, tiled ? TIFFTAG_TILEOFFSETS : TIFFTAG_STRIPOFFSETS, &offsets) &&
          TIFFGetField (tif, tiled ? TIFFTAG_TILEBYTECOUNTS : TIFFTAG_STRIPBYTECOUNTS, &lengths);
  for (uint32_t i = 0; valid && i < count; i++)
    valid = offsets[i] >= 8 && offsets[i] < size &&
            lengths[i] > 0 && lengths[i] <= size - offsets[i];
  TIFFClose (tif);
  return valid;
}

/* GEGL file operations don't return an I/O status. Reject obvious bad inputs
 * before invoking a decoder, and never publish incomplete encoder output.
 */
static gboolean
check_raster (GFile               *file,
              const gchar         *format,
              const GeglRectangle *expected_size,
              goffset             *bytes,
              gboolean            *has_icc,
              guint8             **out_icc,
              gsize               *out_icc_len,
              GError             **error)
{
  g_autoptr (GMappedFile) map = g_mapped_file_new (g_file_peek_path (file), FALSE, error);
  const guchar            *data;
  gsize                    size;
  gboolean                 valid;

  if (! map)
    return FALSE;
  data = (const guchar *) g_mapped_file_get_contents (map);
  size = g_mapped_file_get_length (map);
  if (has_icc)
    *has_icc = FALSE;
  if (g_str_equal (format, "png"))
    valid = size >= 45 && ! memcmp (data, "\211PNG\r\n\032\n\0\0\0\015IHDR", 16) &&
            ! memcmp (data + size - 12, "\0\0\0\0IEND\256B\140\202", 12) &&
            (! expected_size || (read_be32 (data + 16) == (guint32) expected_size->width &&
                                 read_be32 (data + 20) == (guint32) expected_size->height));
  else if (g_str_equal (format, "tiff"))
    {
      /* A short write may leave the magic intact but truncate the IFD. */
      gboolean little = size >= 8 && ! memcmp (data, "II\052\0", 4);
      guint32  offset;
      guint16  entries;

      valid = little || (size >= 8 && ! memcmp (data, "MM\0\052", 4));
      if (valid)
        {
          memcpy (&offset, data + 4, 4);
          offset = little ? GUINT32_FROM_LE (offset) : GUINT32_FROM_BE (offset);
          valid = offset >= 8 && offset <= size - 6;
          if (valid)
            {
              memcpy (&entries, data + offset, 2);
              entries = little ? GUINT16_FROM_LE (entries) : GUINT16_FROM_BE (entries);
              valid = entries > 0 && 12u * entries <= size - offset - 6;
              if (valid && has_icc)
                for (guint i = 0; i < entries; i++)
                  {
                    guint16 tag;

                    memcpy (&tag, data + offset + 2 + i * 12, 2);
                    if ((little ? GUINT16_FROM_LE (tag) : GUINT16_FROM_BE (tag)) == 34675)
                      {
                        *has_icc = TRUE;
                        break;
                      }
                  }
            }
        }
    }
  else if (g_str_equal (format, "jpeg"))
    valid = jpeg_has_eoi (data, size, has_icc);
  else if (g_str_equal (format, "hdr"))
    {
      valid = size >= 16 && (! memcmp (data, "#?RADIANCE", 10) || ! memcmp (data, "#?RGBE", 6));
      if (valid && expected_size)
        {
          /* A short write can leave a perfectly valid header. Only enforce
           * the flat layout on our own staged output. Imported Radiance
           * images may use RLE or another scanline orientation. */
          gchar   resolution[64];
          gint    len = g_snprintf (resolution, sizeof resolution, "\n\n-Y %d +X %d\n",
                                    expected_size->height, expected_size->width);
          guint64 payload = (guint64) expected_size->width * expected_size->height * 4;

          valid = size >= payload + len &&
                  ! memcmp (data + (size - payload - len), resolution, len);
        }
    }
  else
    {
      guint32 length;

      if (size >= 20)
        memcpy (&length, data + 4, 4);
      valid = size >= 20 && ! memcmp (data, "RIFF", 4) && ! memcmp (data + 8, "WEBPVP8", 7) &&
              GUINT32_FROM_LE (length) == size - 8;
    }
  if (valid && expected_size && g_str_equal (format, "tiff"))
    valid = complete_tiff_pixels (file, size, expected_size);
  if (! valid)
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                   "Invalid or incomplete %s file", format);
      return FALSE;
    }
  /* Read the fallback before releasing the validated mapping. A decoder
   * may discard a malformed profile or canonicalize a valid one to sRGB. */
  if (out_icc && out_icc_len && has_icc)
    *out_icc = extract_raster_icc (data, size, format, has_icc, out_icc_len);
  if (bytes)
    *bytes = size;
  return TRUE;
}

const gchar *
gimp_next_raster_format (const gchar *path)
{
  const gchar *ext = strrchr (path, '.');

  if (! ext)
    return NULL;
  if (! g_ascii_strcasecmp (ext, ".hdr"))
    return "hdr";
  if (! g_ascii_strcasecmp (ext, ".png"))
    return "png";
  if (! g_ascii_strcasecmp (ext, ".jpg") || ! g_ascii_strcasecmp (ext, ".jpeg"))
    return "jpeg";
  if (! g_ascii_strcasecmp (ext, ".tif") || ! g_ascii_strcasecmp (ext, ".tiff"))
    return "tiff";
  if (! g_ascii_strcasecmp (ext, ".webp"))
    return "webp";
  return NULL;
}

static guint8 *
inflate_bounded_zlib (const guchar *src,
                      gsize         src_len,
                      gsize         max_out,
                      gsize        *out_len)
{
  g_autoptr (GZlibDecompressor) decomp =
    g_zlib_decompressor_new (G_ZLIB_COMPRESSOR_FORMAT_ZLIB);
  g_autoptr (GByteArray)        out = g_byte_array_new ();
  guchar                        buf[8192];
  gsize                         in_pos = 0;

  *out_len = 0;
  for (;;)
    {
      gsize             bytes_read = 0, bytes_written = 0;
      GConverterResult  res;

      res = g_converter_convert (G_CONVERTER (decomp),
                                 src + in_pos, src_len - in_pos,
                                 buf, sizeof (buf),
                                 in_pos == src_len ? G_CONVERTER_INPUT_AT_END : G_CONVERTER_NO_FLAGS,
                                 &bytes_read, &bytes_written, NULL);
      if (res == G_CONVERTER_ERROR)
        return NULL;
      if (bytes_written > max_out - out->len)
        return NULL;
      if (bytes_written > 0)
        g_byte_array_append (out, buf, (guint) bytes_written);
      in_pos += bytes_read;
      if (res == G_CONVERTER_FINISHED)
        {
          if (out->len == 0)
            return NULL;
          *out_len = out->len;
          return g_byte_array_free (g_steal_pointer (&out), FALSE);
        }
      if (bytes_read == 0 && bytes_written == 0)
        return NULL;
    }
}

static guint8 *
extract_raster_icc (const guchar *data,
                    gsize         size,
                    const gchar  *format,
                    gboolean     *has_icc,
                    gsize        *out_len)
{
  const gsize max_icc = 16u * 1024u * 1024u;

  *out_len = 0;
  if (g_str_equal (format, "webp"))
    {
      /* check_raster validated the RIFF header and container length. */
      for (gsize pos = 12; pos <= size && size - pos >= 8; )
        {
          guint32 length;
          gsize   len;

          memcpy (&length, data + pos + 4, 4);
          len = GUINT32_FROM_LE (length);
          *has_icc = ! memcmp (data + pos, "ICCP", 4);
          pos += 8;
          if (len > size - pos || (len & 1u) > size - pos - len)
            return NULL;
          if (*has_icc)
            {
              if (! len || len > max_icc)
                return NULL;
              *out_len = len;
              return g_memdup2 (data + pos, len);
            }
          pos += len + (len & 1u);
        }
      return NULL;
    }
  if (g_str_equal (format, "png"))
    {
      if (size < 20 || memcmp (data, "\211PNG\r\n\032\n", 8))
        return NULL;
      for (gsize pos = 8; pos <= size && size - pos >= 12; )
        {
          gsize len = read_be32 (data + pos);

          if (! memcmp (data + pos + 4, "IDAT", 4))
            return NULL;
          *has_icc = ! memcmp (data + pos + 4, "iCCP", 4);
          if (len > size - pos - 12)
            return NULL;
          if (*has_icc)
            {
              const guchar *payload = data + pos + 8;
              const guchar *nul = memchr (payload, 0, MIN (len, (gsize) 80));
              gsize         name_len;

              if (! nul)
                return NULL;
              name_len = (gsize) (nul - payload);
              if (name_len + 2 >= len || payload[name_len + 1] != 0)
                return NULL;
              return inflate_bounded_zlib (payload + name_len + 2,
                                           len - name_len - 2, max_icc, out_len);
            }
          pos += len + 12;
        }
      return NULL;
    }

  if (! *has_icc)
    return NULL;

  if (g_str_equal (format, "jpeg"))
    {
      const guchar *parts[255] = { 0 };
      gsize         part_lens[255] = { 0 };
      guint         total_parts = 0;
      gsize         total_len = 0, pos = 2;

      if (size < 4 || data[0] != 0xff || data[1] != 0xd8)
        return NULL;
      while (pos < size)
        {
          guchar marker;
          gsize  len;

          while (pos < size && data[pos] != 0xff)
            pos++;
          while (pos < size && data[pos] == 0xff)
            pos++;
          if (pos >= size)
            break;
          marker = data[pos++];
          if (marker == 0xda || marker == 0xd9)
            break;
          if (marker == 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker == 0x01)
            continue;
          if (pos + 2 > size)
            break;
          len = ((gsize) data[pos] << 8) | data[pos + 1];
          if (len < 2 || len > size - pos)
            break;
          if (marker == 0xe2 && len >= 14 && ! memcmp (data + pos + 2, "ICC_PROFILE\0", 12))
            {
              guint seq, count;
              gsize plen;

              if (len < 16)
                return NULL;
              seq = data[pos + 14];
              count = data[pos + 15];
              if (count == 0 || count > 255 || seq == 0 || seq > count)
                return NULL;
              if (total_parts == 0)
                total_parts = count;
              else if (total_parts != count)
                return NULL;
              if (parts[seq - 1])
                return NULL;
              plen = len - 16;
              if (plen > max_icc - total_len)
                return NULL;
              parts[seq - 1] = data + pos + 16;
              part_lens[seq - 1] = plen;
              total_len += plen;
            }
          pos += len;
        }
      if (total_parts == 0 || total_len == 0)
        return NULL;
      for (guint i = 0; i < total_parts; i++)
        if (! parts[i])
          return NULL;
      {
        guint8 *buf = g_malloc (total_len);
        gsize   dst = 0;

        for (guint i = 0; i < total_parts; i++)
          {
            if (part_lens[i] > 0)
              memcpy (buf + dst, parts[i], part_lens[i]);
            dst += part_lens[i];
          }
        *out_len = total_len;
        return buf;
      }
    }

  if (g_str_equal (format, "tiff"))
    {
      gboolean little = size >= 8 && ! memcmp (data, "II\052\0", 4);
      guint32  offset;
      guint16  entries;

      if (! little && (size < 8 || memcmp (data, "MM\0\052", 4) != 0))
        return NULL;
      memcpy (&offset, data + 4, 4);
      offset = little ? GUINT32_FROM_LE (offset) : GUINT32_FROM_BE (offset);
      if (offset < 8 || offset > size - 6)
        return NULL;
      memcpy (&entries, data + offset, 2);
      entries = little ? GUINT16_FROM_LE (entries) : GUINT16_FROM_BE (entries);
      if (entries == 0 || 12u * entries > size - offset - 6)
        return NULL;
      for (guint i = 0; i < entries; i++)
        {
          const guchar *e = data + offset + 2 + i * 12;
          guint16       tag, type;
          guint32       count, val_off;

          memcpy (&tag, e, 2);
          if ((little ? GUINT16_FROM_LE (tag) : GUINT16_FROM_BE (tag)) != 34675)
            continue;
          memcpy (&type, e + 2, 2);
          memcpy (&count, e + 4, 4);
          memcpy (&val_off, e + 8, 4);
          type = little ? GUINT16_FROM_LE (type) : GUINT16_FROM_BE (type);
          count = little ? GUINT32_FROM_LE (count) : GUINT32_FROM_BE (count);
          if ((type != 1 && type != 7) || count == 0 || count > max_icc)
            return NULL;
          if (count <= 4)
            {
              *out_len = count;
              return g_memdup2 (e + 8, count);
            }
          val_off = little ? GUINT32_FROM_LE (val_off) : GUINT32_FROM_BE (val_off);
          if (val_off > size || count > size - val_off)
            return NULL;
          *out_len = count;
          return g_memdup2 (data + val_off, count);
        }
    }

  return NULL;
}

static gboolean
inject_webp_icc (GFile         *stage,
                 const guint8  *icc_data,
                 gsize          icc_len,
                 gint           width,
                 gint           height,
                 GError       **error)
{
  const gchar  *path = g_file_peek_path (stage);
  gchar        *raw = NULL;
  gsize         size = 0;
  g_autoptr (GByteArray) out = NULL;
  gsize         pos = 12;
  gboolean      has_vp8x = FALSE;
  gboolean      has_image = FALSE;
  gboolean      has_alpha = FALSE;
  guchar        vp8x_payload[10] = { 0 };
  guint32       riff_size;
  guint32       chunk_len_le;
  guint8        zero = 0;

  if (! icc_data || icc_len == 0 || icc_len > 16u * 1024u * 1024u)
    return TRUE;
  if (! g_file_get_contents (path, &raw, &size, error))
    return FALSE;
  if (size < 20 || memcmp (raw, "RIFF", 4) != 0 || memcmp (raw + 8, "WEBP", 4) != 0)
    {
      g_free (raw);
      return TRUE;
    }

  /* Scan existing chunks to check VP8X and alpha presence. */
  while (pos + 8 <= size)
    {
      guint32 csz;
      gsize   padded;

      memcpy (&csz, raw + pos + 4, 4);
      csz = GUINT32_FROM_LE (csz);
      if (csz > size - pos - 8)
        break;
      if ((memcmp (raw + pos, "VP8 ", 4) == 0 && csz >= 10) ||
          (memcmp (raw + pos, "VP8L", 4) == 0 && csz >= 5))
        has_image = TRUE;
      if (memcmp (raw + pos, "VP8X", 4) == 0 && csz >= 10)
        {
          has_vp8x = TRUE;
          memcpy (vp8x_payload, raw + pos + 8, 10);
          vp8x_payload[0] |= 0x20; /* ICCP flag */
        }
      else if (memcmp (raw + pos, "ALPH", 4) == 0)
        {
          has_alpha = TRUE;
        }
      else if (memcmp (raw + pos, "VP8L", 4) == 0 && csz >= 5 && (guchar) raw[pos + 8] == 0x2f)
        {
          if (((guchar) raw[pos + 12] & 0x10) != 0)
            has_alpha = TRUE;
        }
      padded = (gsize) csz + (csz & 1u);
      if (padded > size - pos - 8)
        break;
      pos += 8 + padded;
    }

  /* Never rebuild a truncated RIFF using just the completed chunks.
   * That would give an ICC-only file a seemingly correct length. */
  memcpy (&riff_size, raw + 4, 4);
  if (! has_image || pos != size || GUINT32_FROM_LE (riff_size) != size - 8)
    {
      g_free (raw);
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                           "Invalid or incomplete WebP image data");
      return FALSE;
    }

  if (! has_vp8x)
    {
      guint32 cw = (guint32) MAX (0, width - 1);
      guint32 ch = (guint32) MAX (0, height - 1);

      vp8x_payload[0] = 0x20 | (has_alpha ? 0x10 : 0x00);
      vp8x_payload[4] = (guchar) (cw & 0xff);
      vp8x_payload[5] = (guchar) ((cw >> 8) & 0xff);
      vp8x_payload[6] = (guchar) ((cw >> 16) & 0xff);
      vp8x_payload[7] = (guchar) (ch & 0xff);
      vp8x_payload[8] = (guchar) ((ch >> 8) & 0xff);
      vp8x_payload[9] = (guchar) ((ch >> 16) & 0xff);
    }

  out = g_byte_array_sized_new (size + icc_len + 32);
  g_byte_array_append (out, (const guint8 *) "RIFF\0\0\0\0WEBP", 12);
  g_byte_array_append (out, (const guint8 *) "VP8X", 4);
  chunk_len_le = GUINT32_TO_LE (10);
  g_byte_array_append (out, (const guint8 *) &chunk_len_le, 4);
  g_byte_array_append (out, vp8x_payload, 10);

  g_byte_array_append (out, (const guint8 *) "ICCP", 4);
  chunk_len_le = GUINT32_TO_LE ((guint32) icc_len);
  g_byte_array_append (out, (const guint8 *) &chunk_len_le, 4);
  g_byte_array_append (out, icc_data, icc_len);
  if (icc_len & 1u)
    g_byte_array_append (out, &zero, 1);

  pos = 12;
  while (pos + 8 <= size)
    {
      guint32 csz;
      gsize   padded;

      memcpy (&csz, raw + pos + 4, 4);
      csz = GUINT32_FROM_LE (csz);
      if (csz > size - pos - 8)
        break;
      padded = (gsize) csz + (csz & 1u);
      if (padded > size - pos - 8)
        break;
      if (memcmp (raw + pos, "VP8X", 4) != 0 && memcmp (raw + pos, "ICCP", 4) != 0)
        g_byte_array_append (out, (const guint8 *) raw + pos, 8 + padded);
      pos += 8 + padded;
    }

  g_free (raw);
  riff_size = GUINT32_TO_LE ((guint32) (out->len - 8));
  memcpy (out->data + 4, &riff_size, 4);
  return g_file_set_contents (path, (const gchar *) out->data, out->len, error);
}

static gboolean
extract_jfif_dpi (const gchar *path,
                  gdouble     *out_x,
                  gdouble     *out_y)
{
  g_autoptr (GMappedFile) map = g_mapped_file_new (path, FALSE, NULL);
  const guchar           *data;
  gsize                   size, pos = 2;

  if (! map)
    return FALSE;
  data = (const guchar *) g_mapped_file_get_contents (map);
  size = g_mapped_file_get_length (map);
  if (size < 20 || data[0] != 0xff || data[1] != 0xd8)
    return FALSE;
  while (pos + 4 <= size)
    {
      guchar  marker;
      guint16 seg_len;

      if (data[pos] != 0xff)
        break;
      while (pos < size && data[pos] == 0xff)
        pos++;
      if (pos >= size)
        break;
      marker = data[pos++];
      if (marker == 0xda || marker == 0xd9)
        break;
      if (marker == 0x01 || (marker >= 0xd0 && marker <= 0xd7))
        continue;
      if (pos + 2 > size)
        break;
      seg_len = ((guint16) data[pos] << 8) | data[pos + 1];
      if (seg_len < 2 || pos + seg_len > size)
        break;
      if (marker == 0xe0 && seg_len >= 16 &&
          memcmp (data + pos + 2, "JFIF\0", 5) == 0)
        {
          guchar  units = data[pos + 9];
          guint16 xd = ((guint16) data[pos + 10] << 8) | data[pos + 11];
          guint16 yd = ((guint16) data[pos + 12] << 8) | data[pos + 13];

          if (xd > 0 && yd > 0)
            {
              if (units == 1)
                {
                  *out_x = (gdouble) xd;
                  *out_y = (gdouble) yd;
                  return TRUE;
                }
              if (units == 2)
                {
                  *out_x = (gdouble) xd * 2.54;
                  *out_y = (gdouble) yd * 2.54;
                  return TRUE;
                }
            }
          return FALSE;
        }
      pos += seg_len;
    }
  return FALSE;
}

static GeglBuffer *
decode_raster (GFile               *file,
               const gchar         *op,
               const GeglRectangle *expected,
               GeglMetadataStore   *metadata,
               GError             **error)
{
  g_autoptr (GeglNode) graph = gegl_node_new ();
  GeglBuffer          *buffer = NULL;
  GeglNode            *load, *sink;
  GeglRectangle        bounds;
  gint                 limit = expected ? GIMP_MAX_IMAGE_SIZE : 32768;

  if (metadata && gegl_operation_find_property (op, "metadata") != NULL)
    load = gegl_node_new_child (graph, "operation", op, "path", g_file_peek_path (file),
                                "metadata", metadata, NULL);
  else
    load = gegl_node_new_child (graph, "operation", op, "path", g_file_peek_path (file), NULL);
  bounds = gegl_node_get_bounding_box (load);
  if (bounds.width < 1 || bounds.height < 1 ||
      bounds.width > limit || bounds.height > limit ||
      (expected && (bounds.width != expected->width || bounds.height != expected->height)))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Invalid image dimensions");
      return NULL;
    }
  sink = gegl_node_new_child (graph, "operation", "gegl:buffer-sink", "buffer", &buffer, NULL);
  gegl_node_link (load, sink);
  gegl_node_process (sink);
  if (! buffer)
    g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Cannot decode image");
  else if (expected && (gegl_buffer_get_width (buffer) != expected->width ||
                        gegl_buffer_get_height (buffer) != expected->height))
    {
      g_clear_object (&buffer);
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Cannot decode image at requested dimensions");
    }
  return buffer;
}

/* Keep the decoded pixels usable even if their embedded profile is invalid.
 * WebP needs assignment after the layer exists, other decoders supply a
 * working space before copying samples into the image. */
static void
import_embedded_profile (GimpNextSession *session,
                         GimpImage       *image,
                         const guint8    *bytes,
                         gsize            length,
                         gboolean         assign)
{
  g_autoptr (GError)           error = NULL;
  g_autoptr (GimpColorProfile) profile = NULL;

  if (! bytes || ! length)
    return;
  profile = gimp_color_profile_new_from_icc_profile (bytes, length, &error);
  if (profile && (assign ? gimp_image_assign_color_profile (image, profile, NULL, &error)
                         : gimp_image_set_color_profile (image, profile, &error)))
    return;

  g_ptr_array_add (session->warnings,
                   g_strdup_printf ("Could not %s the embedded ICC profile. Colors may differ. %s",
                                    profile ? "assign" : "read",
                                    error ? error->message : ""));
}

/* GEGL interprets any scanline starting with red=green=2 as an RLE
 * marker, including valid blue pixels. In flat RGBE, a normalized pixel
 * with that prefix always has the high bit of blue set. Decode ordinary
 * flat scanlines directly and leave compressed/other layouts to GEGL. */
static gboolean
read_flat_rgbe (GFile       *file,
                GeglBuffer **buffer,
                GError     **error)
{
  g_autoptr (GMappedFile) map = g_mapped_file_new (g_file_peek_path (file), FALSE, error);
  const gchar            *header, *size_line, *end;
  const guint8           *data;
  gsize                   size, available;
  g_autofree gchar       *line = NULL;
  g_autofree gfloat      *row = NULL;
  gdouble                 gain[3] = { 1.0, 1.0, 1.0 };
  guint                   width, height;
  gchar                   extra;

  if (! map)
    return FALSE;
  header = g_mapped_file_get_contents (map);
  size = g_mapped_file_get_length (map);
  size_line = g_strstr_len (header, MIN (size, 65536), "\n\n-Y ");
  if (! size_line || ! g_strstr_len (header, size_line - header, "FORMAT=32-bit_rle_rgbe"))
    return TRUE;
  size_line += 2;
  end = memchr (size_line, '\n', MIN (header + size - size_line, 64));
  if (! end)
    return TRUE;
  line = g_strndup (size_line, end - size_line);
  if (sscanf (line, "-Y %5u +X %5u%c", &height, &width, &extra) != 2 ||
      ! width || ! height || width > 32768 || height > 32768)
    return TRUE;

  data = (const guint8 *) (end + 1);
  available = size - (end + 1 - header);
  if (available >= 4 && data[0] == 2 && data[1] == 2 && !(data[2] & 0x80))
    return TRUE;
  if (available != (guint64) width * height * 4)
    {
      /* Old-style RLE uses a 1,1,1 repeat marker. */
      for (gsize i = 0; i + 4 <= available; i += 4)
        if (data[i] == 1 && data[i + 1] == 1 && data[i + 2] == 1)
          return TRUE;
      if (available > (guint64) width * height * 4)
        return TRUE;
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                           "Incomplete Radiance pixel data");
      return FALSE;
    }

  /* Match the decoder's cumulative exposure and per-channel correction. */
  for (const gchar *p = header; p < size_line; )
    {
      const gchar *next = memchr (p, '\n', size_line - p);

      if (! next)
        break;
      if (g_str_has_prefix (p, "EXPOSURE=") || g_str_has_prefix (p, "COLORCORR="))
        {
          gboolean exposure = *p == 'E';
          gchar   *value = g_strndup (p, next - p);
          gchar   *number = strchr (value, '=') + 1;

          for (gint c = 0; c < 3; c++)
            {
              gchar   *rest;
              gdouble  multiplier = g_ascii_strtod (number, &rest);

              if (rest == number || ! isfinite (multiplier))
                break;
              gain[c] *= multiplier;
              if (! exposure)
                number = rest;
            }
          g_free (value);
        }
      p = next + 1;
    }

  *buffer = gegl_buffer_new (GEGL_RECTANGLE (0, 0, width, height), babl_format ("RGBA float"));
  row = g_new (gfloat, width * 4);
  for (guint y = 0; y < height; y++)
    {
      for (guint x = 0; x < width; x++, data += 4)
        {
          gfloat factor = data[3] ? ldexpf (1.0f, data[3] - 136) : 0.0f;

          for (gint c = 0; c < 3; c++)
            row[4 * x + c] = data[c] * factor * gain[c];
          row[4 * x + 3] = 1.0f;
        }
      gegl_buffer_set (*buffer, GEGL_RECTANGLE (0, y, width, 1), 0, NULL, row, GEGL_AUTO_ROWSTRIDE);
    }
  return TRUE;
}

GimpImage *
gimp_next_import_image (GimpNextSession  *session,
                        const gchar      *path,
                        GError          **error)
{
  g_autoptr (GFile)             file = g_file_new_for_path (path);
  g_autofree gchar             *name = g_file_get_basename (file);
  gchar                        *ext = strrchr (name, '.');
  const gchar                  *op;
  const gchar                  *format = gimp_next_raster_format (name);
  g_autoptr (GeglBuffer)        buffer = NULL;
  g_autoptr (GeglMetadataStore) gegl_meta = gegl_metadata_hash_new ();
  GeglRectangle                 bounds;
  GimpPrecision                 precision = GIMP_PRECISION_U8_NON_LINEAR;
  GimpImage                    *image;
  GimpLayer                    *layer;
  const Babl                   *src_space = NULL;
  gboolean                      has_icc;
  g_autofree guint8            *raw_icc = NULL;
  gsize                         raw_icc_len = 0;
  guint                         warnings_before_profile;

  if (! format)
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Expected a PNG, JPEG, TIFF, HDR or WebP path");
      return NULL;
    }
  op = g_str_equal (format, "png") ? "gegl:png-load" :
       g_str_equal (format, "jpeg") ? "gegl:jpg-load" :
       g_str_equal (format, "hdr") ? "gegl:rgbe-load" :
       g_str_equal (format, "tiff") ? "gegl:tiff-load" : "gegl:webp-load";
  *ext = '\0';
  if (! gegl_has_operation (op) || ! g_file_test (path, G_FILE_TEST_IS_REGULAR))
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                   "Cannot open %s with %s", path, op);
      return NULL;
    }
  if (! check_raster (file, format, NULL, NULL, &has_icc, &raw_icc, &raw_icc_len, error))
    return NULL;

  if (g_str_equal (format, "hdr") && ! read_flat_rgbe (file, &buffer, error))
    return NULL;
  if (! buffer)
    buffer = decode_raster (file, op, NULL, gegl_meta, error);
  if (! buffer)
    return NULL;
  bounds = *gegl_buffer_get_extent (buffer);
  {
    const Babl  *buf_fmt   = gegl_buffer_get_format (buffer);
    const Babl  *comp_type = babl_format_get_type (buf_fmt, 0);
    const gchar *fmt_name  = babl_get_name (buf_fmt);
    gboolean     non_linear = fmt_name != NULL &&
                              (strchr (fmt_name, '\'') != NULL ||
                               strstr (fmt_name, "sRGB") != NULL);

    src_space = babl_format_get_space (buf_fmt);
    if (comp_type == babl_type ("float"))
      precision = non_linear ? GIMP_PRECISION_FLOAT_NON_LINEAR
                             : GIMP_PRECISION_FLOAT_LINEAR;
    else if (comp_type == babl_type ("double"))
      precision = non_linear ? GIMP_PRECISION_DOUBLE_NON_LINEAR
                             : GIMP_PRECISION_DOUBLE_LINEAR;
    else if (comp_type == babl_type ("half"))
      precision = non_linear ? GIMP_PRECISION_HALF_NON_LINEAR
                             : GIMP_PRECISION_HALF_LINEAR;
    else if (comp_type == babl_type ("u32"))
      precision = non_linear ? GIMP_PRECISION_U32_NON_LINEAR
                             : GIMP_PRECISION_U32_LINEAR;
    else if (comp_type == babl_type ("u16"))
      precision = non_linear ? GIMP_PRECISION_U16_NON_LINEAR
                             : GIMP_PRECISION_U16_LINEAR;
    else
      precision = GIMP_PRECISION_U8_NON_LINEAR;
  }

  image = gimp_create_image (session->gimp, bounds.width, bounds.height, GIMP_RGB, precision, FALSE);
  if (! image)
    return NULL;
  gimp_image_undo_disable (image);
  gimp_image_set_imported_file (image, file);

  warnings_before_profile = session->warnings->len;

  /* Preserve embedded ICC profile BEFORE copying pixels so wide-gamut
   * images (Display P3, Adobe RGB, ProPhoto) are NOT converted to sRGB.
   */
  if (src_space && src_space != babl_space ("sRGB"))
    {
      int         icc_len = 0;
      const char *icc_bytes = babl_space_get_icc (src_space, &icc_len);

      if (icc_len > 0)
        import_embedded_profile (session, image, (const guint8 *) icc_bytes, icc_len, FALSE);
    }

  if (has_icc && ! g_str_equal (format, "webp") &&
      ! gimp_image_get_color_profile (image) &&
      session->warnings->len == warnings_before_profile)
    {
      gboolean valid_srgb = FALSE;

      if (raw_icc && raw_icc_len > 0)
        {
          g_autoptr (GimpColorProfile) embedded =
            gimp_color_profile_new_from_icc_profile (raw_icc, raw_icc_len, NULL);
          if (embedded && gimp_color_profile_is_rgb (embedded))
            {
              g_autoptr (GimpColorProfile) srgb = gimp_color_profile_new_rgb_srgb ();
              const Babl *prof_space = gimp_color_profile_get_space (
                embedded, GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC, NULL);

              valid_srgb = gimp_color_profile_is_equal (embedded, srgb) ||
                           prof_space == babl_space ("sRGB");
            }
        }
      if (! valid_srgb)
        g_ptr_array_add (session->warnings,
                         g_strdup ("The decoder did not preserve the embedded ICC profile. Colors may differ."));
    }

  /* Preserve the decoder's alpha model, including RGB-only imports. */
  layer = gimp_layer_new (image, bounds.width, bounds.height,
                          gimp_image_get_layer_format (image,
                            babl_format_has_alpha (gegl_buffer_get_format (buffer))),
                          *name ? name : "Illustration", 1.0,
                          gimp_image_get_default_new_layer_mode (image));
  if (layer)
    gegl_buffer_copy (buffer, &bounds, GEGL_ABYSS_NONE,
                      gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)), NULL);
  if (! layer || ! gimp_image_add_layer (image, layer, NULL, 0, FALSE))
    {
      g_clear_object (&layer);
      g_object_unref (image);
      return NULL;
    }

  /* gegl:webp-load ignores WebP ICCP chunks and labels raw samples as sRGB.
   * Assign the embedded ICCP profile without altering pixel values.
   */
  if (g_str_equal (format, "webp"))
    {
      if (raw_icc && raw_icc_len > 0)
        import_embedded_profile (session, image, raw_icc, raw_icc_len, TRUE);
      else if (has_icc)
        g_ptr_array_add (session->warnings,
                         g_strdup ("The embedded ICC profile is empty, truncated or too large. Colors may differ."));
    }

  /* Auto-rotate sideways phone photos & TIFFs carrying EXIF Orientation 2..8,
   * preserve EXIF/XMP metadata, and restore source DPI (EXIF -> JFIF -> GEGL).
   */
  {
    GimpMetadata *metadata = gimp_metadata_load_from_file (file, NULL);
    gdouble       xres = 0.0, yres = 0.0;
    gboolean      got_res = FALSE;
    gboolean      swapped_axes = FALSE;

    if (metadata)
      {
        GimpUnit          *unit = NULL;
        GExiv2Orientation  orient;

        if (gimp_metadata_get_resolution (metadata, &xres, &yres, &unit) &&
            xres >= 1.0 && yres >= 1.0 && xres <= 2400.0 && yres <= 2400.0)
          got_res = TRUE;

        G_GNUC_BEGIN_IGNORE_DEPRECATIONS
        orient = gexiv2_metadata_try_get_orientation (GEXIV2_METADATA (metadata), NULL);
        if (orient != GEXIV2_ORIENTATION_UNSPECIFIED &&
            orient != GEXIV2_ORIENTATION_NORMAL)
          {
            if (orient == GEXIV2_ORIENTATION_ROT_90 ||
                orient == GEXIV2_ORIENTATION_ROT_270 ||
                orient == GEXIV2_ORIENTATION_ROT_90_HFLIP ||
                orient == GEXIV2_ORIENTATION_ROT_90_VFLIP)
              swapped_axes = TRUE;
            gimp_image_apply_metadata_orientation (image,
                                                   gimp_get_user_context (session->gimp),
                                                   metadata, NULL);
            gexiv2_metadata_try_set_orientation (GEXIV2_METADATA (metadata),
                                                 GEXIV2_ORIENTATION_NORMAL, NULL);
          }
        G_GNUC_END_IGNORE_DEPRECATIONS
        gimp_image_set_metadata (image, metadata, FALSE);
        g_object_unref (metadata);
      }

    /* The GEGL metadata store can report a default of 300 dpi when the
     * JPEG loader has not supplied resolution. Prefer an explicit JFIF
     * density, including dots per centimetre, after checking EXIF. */
    if (! got_res && g_str_equal (format, "jpeg"))
      got_res = extract_jfif_dpi (path, &xres, &yres);

    if (! got_res)
      {
        GeglResolutionUnit g_unit = GEGL_RESOLUTION_UNIT_NONE;
        gfloat             gx = 0.0f, gy = 0.0f;

        if (gegl_metadata_get_resolution (GEGL_METADATA (gegl_meta), &g_unit, &gx, &gy) &&
            gx > 0.0f && gy > 0.0f)
          {
            if (g_unit == GEGL_RESOLUTION_UNIT_DPM)
              {
                xres = (gdouble) gx * 0.0254;
                yres = (gdouble) gy * 0.0254;
                got_res = TRUE;
              }
            else if (g_unit == GEGL_RESOLUTION_UNIT_DPI)
              {
                xres = (gdouble) gx;
                yres = (gdouble) gy;
                got_res = TRUE;
              }
          }
      }

    if (got_res && swapped_axes)
      {
        gdouble tmp = xres;
        xres = yres;
        yres = tmp;
      }

    if (got_res && xres >= 1.0 && yres >= 1.0 && xres <= 2400.0 && yres <= 2400.0)
      gimp_image_set_resolution (image, xres, yres);
  }

  gimp_image_undo_enable (image);
  gimp_image_clean_all (image);
  return image;
}

static gchar *
destination_key (GFile *file)
{
  g_autofree gchar *folded = g_utf8_casefold (g_file_peek_path (file), -1);

  return g_utf8_normalize (folded, -1, G_NORMALIZE_DEFAULT);
}

/* A project can be moved while its tab still owns the old save path.
 * Match the same normalized basename and parent identity as a recipe,
 * even when there is no file left at the destination to stat.
 */
static gboolean
same_missing_destination (GFile *file,
                          GFile *source)
{
  g_autofree gchar     *key = destination_key (file);
  g_autofree gchar     *other = destination_key (source);
  g_autoptr (GFile)     parent = NULL;
  g_autoptr (GFile)     source_parent = NULL;
  g_autoptr (GFileInfo) info = NULL;
  g_autoptr (GFileInfo) original = NULL;
  const gchar          *id;

  if (g_str_equal (key, other))
    return TRUE;
  if (g_strcmp0 (strrchr (key, G_DIR_SEPARATOR), strrchr (other, G_DIR_SEPARATOR)))
    return FALSE;
  parent = g_file_get_parent (file);
  source_parent = g_file_get_parent (source);
  if (! parent || ! source_parent)
    return FALSE;
  info = g_file_query_info (parent, G_FILE_ATTRIBUTE_ID_FILE, G_FILE_QUERY_INFO_NONE, NULL, NULL);
  original = g_file_query_info (source_parent, G_FILE_ATTRIBUTE_ID_FILE, G_FILE_QUERY_INFO_NONE, NULL, NULL);
  id = info ? g_file_info_get_attribute_string (info, G_FILE_ATTRIBUTE_ID_FILE) : NULL;
  return id && original &&
         g_strcmp0 (id, g_file_info_get_attribute_string (original, G_FILE_ATTRIBUTE_ID_FILE)) == 0;
}

static gboolean
check_open_destination (Gimp       *gimp,
                        GimpImage  *owner,
                        GFile      *file,
                        GFileInfo  *info,
                        GError    **error)
{
  const gchar *dest_id = info ? g_file_info_get_attribute_string (info, G_FILE_ATTRIBUTE_ID_FILE) : NULL;

  for (GList *iter = gimp_get_image_iter (gimp); iter; iter = iter->next)
    {
      GimpImage *other = iter->data;
      GFile     *source;

      if (other == owner)
        continue;
      source = gimp_image_get_file (other);
      if (! source)
        source = gimp_image_get_imported_file (other);
      if (! source)
        continue;

      /* A path may still belong to an open tab after an external deletion.
       * For existing targets, also detect hard links and filesystem aliases. */
      if (! g_file_equal (file, source) &&
          (info || ! same_missing_destination (file, source)))
        {
          g_autoptr (GFileInfo) original = NULL;

          if (! dest_id)
            continue;
          original = g_file_query_info (source, G_FILE_ATTRIBUTE_ID_FILE,
                                        G_FILE_QUERY_INFO_NONE, NULL, NULL);
          if (! original || g_strcmp0 (dest_id, g_file_info_get_attribute_string (original, G_FILE_ATTRIBUTE_ID_FILE)))
            continue;
        }
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "This file is open in another document. Choose a different destination.");
      return FALSE;
    }
  return TRUE;
}

static gboolean
check_copy_path (GFile      *file,
                 GFileType   type,
                 GFile      *source,
                 Gimp       *gimp,
                 GimpImage  *owner,
                 GError    **error)
{
  g_autoptr (GFileInfo) info = NULL;
  g_autoptr (GError)    local_error = NULL;
  gboolean              target = type == G_FILE_TYPE_REGULAR;

  info = g_file_query_info (file,
                            G_FILE_ATTRIBUTE_STANDARD_TYPE ","
                            G_FILE_ATTRIBUTE_ACCESS_CAN_WRITE ","
                            G_FILE_ATTRIBUTE_UNIX_MODE ","
                            G_FILE_ATTRIBUTE_ID_FILE,
                            target ? G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS :
                                     G_FILE_QUERY_INFO_NONE,
                            NULL, &local_error);
  if (! info)
    {
      if (target && g_error_matches (local_error, G_IO_ERROR, G_IO_ERROR_NOT_FOUND))
        {
          if (source && same_missing_destination (file, source))
            {
              g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_SOURCE,
                                   "Choose a different destination from the source file");
              return FALSE;
            }
          return ! gimp || check_open_destination (gimp, owner, file, NULL, error);
        }
      g_propagate_error (error, g_steal_pointer (&local_error));
      return FALSE;
    }

  /* A rename alone would also replace a read-only file. Never follow a
   * destination symlink or replace the source via a different path.
   */
  if (source)
    {
      g_autoptr (GFileInfo) original = g_file_query_info (source, G_FILE_ATTRIBUTE_ID_FILE,
                                                         G_FILE_QUERY_INFO_NONE, NULL, NULL);
      g_autoptr (GFileInfo) linked = NULL;
      const gchar          *id;

      if (g_file_info_get_file_type (info) == G_FILE_TYPE_SYMBOLIC_LINK)
        linked = g_file_query_info (file, G_FILE_ATTRIBUTE_ID_FILE,
                                    G_FILE_QUERY_INFO_NONE, NULL, NULL);
      id = g_file_info_get_attribute_string (linked ? linked : info, G_FILE_ATTRIBUTE_ID_FILE);

      if (original && id &&
          g_strcmp0 (id, g_file_info_get_attribute_string (original, G_FILE_ATTRIBUTE_ID_FILE)) == 0)
        {
          g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_SOURCE,
                               "Choose a different destination from the source file");
          return FALSE;
        }
    }
  if (gimp && ! check_open_destination (gimp, owner, file, info, error))
    return FALSE;
  if (g_file_info_get_file_type (info) != type ||
      ! g_file_info_get_attribute_boolean (info, G_FILE_ATTRIBUTE_ACCESS_CAN_WRITE) ||
      (g_file_info_has_attribute (info, G_FILE_ATTRIBUTE_UNIX_MODE) &&
       ! (g_file_info_get_attribute_uint32 (info, G_FILE_ATTRIBUTE_UNIX_MODE) & 0222)))
    {
      g_set_error (error, G_IO_ERROR, G_IO_ERROR_PERMISSION_DENIED,
                   "Not a writable %s: %s", target ? "regular file" : "directory",
                   g_file_peek_path (file));
      return FALSE;
    }
  return TRUE;
}

/* Stock GIMP 3.2.8 interprets palette bytes in the space active when
 * PROP_COLORMAP is read. Its writer emits that property first and the
 * ICC profile later. Move just the palette in our staged output, after
 * the image parasites. The property list length and every layer, channel
 * and tile offset stay unchanged. Never rewrite the user's original. */
static gboolean
order_indexed_profile (GFile         *stage,
                       XcfInfo       *info,
                       GError       **error)
{
  g_autoptr (GFileInputStream) reader = NULL;
  GInputStream *input;
  goffset       start = info->file_version >= 4 ? 30 : 26;
  guchar        palette[12 + GIMP_IMAGE_COLORMAP_SIZE];
  guchar        block[65536];
  guint32       length;
  gsize         n;

  if (! g_output_stream_flush (info->output, NULL, error))
    return FALSE;
  reader = g_file_read (stage, NULL, error);
  if (! reader)
    return FALSE;
  input = G_INPUT_STREAM (reader);
  if (! g_seekable_seek (G_SEEKABLE (reader), start, G_SEEK_SET, NULL, error) ||
      ! g_input_stream_read_all (input, palette, 8, &n, NULL, error))
    return FALSE;
  if (n != 8 || read_be32 (palette) != PROP_COLORMAP)
    goto invalid;
  length = read_be32 (palette + 4);
  if (length < 4 || length > sizeof (palette) - 8)
    goto invalid;
  if (! g_input_stream_read_all (input, palette + 8, length, &n, NULL, error) ||
      ! g_seekable_seek (info->seekable, start, G_SEEK_SET, NULL, error))
    return FALSE;
  if (n != length)
    goto invalid;

  for (;;)
    {
      guint32 type;
      guint32 remaining;

      if (! g_input_stream_read_all (input, block, 8, &n, NULL, error))
        return FALSE;
      if (n != 8 || (type = read_be32 (block)) == PROP_END)
        goto invalid;
      remaining = read_be32 (block + 4);
      if (! g_output_stream_write_all (info->output, block, 8, NULL, NULL, error))
        return FALSE;
      while (remaining)
        {
          gsize count = MIN (remaining, sizeof (block));

          if (! g_input_stream_read_all (input, block, count, &n, NULL, error))
            return FALSE;
          if (n != count)
            goto invalid;
          if (! g_output_stream_write_all (info->output, block, count, NULL, NULL, error))
            return FALSE;
          remaining -= count;
        }
      if (type == PROP_PARASITES)
        break;
    }
  return g_output_stream_write_all (info->output, palette, length + 8, NULL, NULL, error);

invalid:
  g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                       "Could not save indexed palette with its working profile");
  return FALSE;
}

static gboolean
write_xcf_copy (Gimp          *gimp,
                GimpImage     *image,
                GFile         *file,
                GFile         *stage,
                GOutputStream *output,
                GError       **error)
{
  XcfInfo  info = { 0 };
  gboolean compress = gimp_image_get_xcf_compression (image);

  /* Match 3.2.8's xcf_save_stream() format selection, but keep the write
   * result. That wrapper overwrites it with the result of closing the stream,
   * which can succeed even after a short write.
   */
  info.gimp             = gimp;
  info.file             = file;
  info.output           = output;
  info.seekable         = G_SEEKABLE (output);
  info.compression      = compress ? COMPRESS_ZLIB : COMPRESS_RLE;
  info.file_version     = gimp_image_get_xcf_version (image, compress, NULL, NULL, NULL);
  info.bytes_per_offset = info.file_version >= 11 ? 8 : 4;

  if (! xcf_save_image (&info, image, error))
    return FALSE;
  if (gimp_image_get_base_type (image) == GIMP_INDEXED && gimp_image_get_color_profile (image))
    return order_indexed_profile (stage, &info, error);
  return TRUE;
}

static gboolean
sync_output (GOutputStream  *output,
             GError        **error)
{
  if (! g_output_stream_flush (output, NULL, error))
    return FALSE;

#ifdef G_OS_UNIX
  if (G_IS_FILE_DESCRIPTOR_BASED (output) &&
      fsync (g_file_descriptor_based_get_fd (G_FILE_DESCRIPTOR_BASED (output))) < 0)
    {
      g_set_error (error, G_FILE_ERROR, g_file_error_from_errno (errno),
                   "Cannot sync copy: %s", g_strerror (errno));
      return FALSE;
    }
#endif
  return TRUE;
}

static gboolean write_raster_copy (GimpImage       *image,
                                    GFile           *stage,
                                    GimpNextOutput  *options,
                                    GeglBuffer      *render,
                                    GError         **error);

static gboolean
check_destination (GimpImage  *image,
                   GFile      *file,
                   GFile      *parent,
                   gboolean    replace_project,
                   gboolean    allow_overwrite_imported,
                   GError    **error)
{
  GFile *source = replace_project ? NULL : gimp_image_get_file (image);

  if (! source && ! allow_overwrite_imported)
    source = gimp_image_get_imported_file (image);
  if (! parent)
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Invalid destination");
      return FALSE;
    }
  if (source && g_file_equal (file, source))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_SOURCE,
                           "Choose a different destination from the source file");
      return FALSE;
    }
  if (! check_copy_path (parent, G_FILE_TYPE_DIRECTORY, NULL, NULL, NULL, error) ||
      ! check_copy_path (file, G_FILE_TYPE_REGULAR, source, image->gimp, image, error))
    return FALSE;

  return TRUE;
}

static gboolean
has_xcf_extension (const gchar *path)
{
  g_autofree gchar *lower = NULL;

  if (! path || ! *path)
    return FALSE;
  /* Native writer emits uncompressed XCF streams (with internal tile compression),
   * never outer gzip/bzip2/xz wrappers; require a plain .xcf suffix.
   */
  lower = g_ascii_strdown (path, -1);
  return g_str_has_suffix (lower, ".xcf");
}

/* Raw PSD and studio transfers use tightly packed, row-major samples.
 * Bound scratch memory even when exporting a full-resolution float layer. */
static gboolean
write_raw_pixels (GeglBuffer     *buffer,
                  const Babl     *format,
                  GOutputStream  *output,
                  GError        **error)
{
  const GeglRectangle *extent = gegl_buffer_get_extent (buffer);
  gsize                stride = (gsize) extent->width * babl_format_get_bytes_per_pixel (format);
  gint                 rows = MIN ((gsize) extent->height, MAX (1, (1024 * 1024) / stride));
  g_autofree guchar   *pixels = g_malloc_n (rows, stride);

  for (gint y = 0; y < extent->height; y += rows)
    {
      GeglRectangle rect = { extent->x, extent->y + y, extent->width, MIN (rows, extent->height - y) };

      gegl_buffer_get (buffer, &rect, 1.0, format, pixels, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      if (! g_output_stream_write_all (output, pixels, stride * rect.height, NULL, NULL, error))
        return FALSE;
    }
  return TRUE;
}

static gboolean
write_atomic_ex (GimpImage       *image,
                 const gchar     *dest_path,
                 GimpNextOutput  *options,
                 GeglBuffer      *render,
                 const Babl      *raw_format,
                 GBytes          *encoded,
                 gboolean         replace_project,
                 gboolean         allow_overwrite_imported,
                 GError         **error)
{
  g_autoptr (GFile)         file = g_file_new_for_path (dest_path);
  g_autoptr (GFile)         parent = g_file_get_parent (file);
  g_autoptr (GFile)         stage = NULL;
  g_autoptr (GOutputStream) output = NULL;
  g_autofree gchar         *uuid = NULL;
  g_autofree gchar         *name = NULL;
  g_autoptr (GFileInfo)     existing_info = NULL;
  guint32                   target_mode = 0;
  gboolean                  has_target_mode = FALSE;
  gboolean                  success;

  if (! check_destination (image, file, parent, replace_project, allow_overwrite_imported, error))
    return FALSE;
  if (! options && ! raw_format && ! encoded && ! has_xcf_extension (dest_path))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Project save destination must use the .xcf extension");
      return FALSE;
    }

  /* D11 fix: preserve existing file permissions (e.g. 0644) instead of forcing 0600 on every save! */
  existing_info = g_file_query_info (file, G_FILE_ATTRIBUTE_UNIX_MODE,
                                     G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS, NULL, NULL);
  if (existing_info && g_file_info_has_attribute (existing_info, G_FILE_ATTRIBUTE_UNIX_MODE))
    {
      target_mode = g_file_info_get_attribute_uint32 (existing_info, G_FILE_ATTRIBUTE_UNIX_MODE) & 07777;
      has_target_mode = TRUE;
    }

  /* A direct g_file_replace() can truncate the target in place. Stage both
   * encoders in a sibling file respecting user umask (not G_FILE_CREATE_PRIVATE 0600).
   */
  uuid = g_uuid_string_random ();
  name = g_strconcat (".gimp-next-", uuid, ".tmp", NULL);
  stage = g_file_get_child (parent, name);
  output = G_OUTPUT_STREAM (g_file_create (stage, G_FILE_CREATE_NONE, NULL, error));
  if (! output)
    return FALSE;

  if (options)
    {
      /* GEGL takes a path and may replace the inode. Sync the final file. */
      success = g_output_stream_close (output, NULL, error) &&
                write_raster_copy (image, stage, options, render, error);
    }
  else
    {
      success = encoded ? g_output_stream_write_all (output, g_bytes_get_data (encoded, NULL),
                                                       g_bytes_get_size (encoded), NULL, NULL, error) :
                raw_format ? write_raw_pixels (render, raw_format, output, error) :
                             write_xcf_copy (image->gimp, image, file, stage, output, error);
      if (success)
        success = sync_output (output, error);
      if (! g_output_stream_close (output, NULL, success ? error : NULL))
        success = FALSE;
    }
  if (success && has_target_mode)
    g_file_set_attribute_uint32 (stage, G_FILE_ATTRIBUTE_UNIX_MODE, target_mode,
                                 G_FILE_QUERY_INFO_NOFOLLOW_SYMLINKS, NULL, NULL);
  if (success)
    success = g_file_move (stage, file,
                           G_FILE_COPY_OVERWRITE | G_FILE_COPY_NO_FALLBACK_FOR_MOVE,
                           NULL, NULL, NULL, error);
  if (! success)
    g_file_delete (stage, NULL, NULL);
  return success;
}

static gboolean
write_atomic (GimpImage       *image,
              const gchar     *dest_path,
              GimpNextOutput  *options,
              GeglBuffer      *render,
              gboolean         replace_project,
              GError         **error)
{
  return write_atomic_ex (image, dest_path, options, render, NULL, NULL, replace_project, FALSE, error);
}

gboolean
gimp_next_save_xcf_copy (GimpNextSession  *session,
                         GimpImage        *image,
                         const gchar      *dest_path,
                         GError          **error)
{
  return write_atomic (image, dest_path, NULL, NULL, FALSE, error);
}

gboolean
gimp_next_write_png8 (GimpImage    *image,
                      const gchar  *path,
                      GBytes       *encoded,
                      GError      **error)
{
  return write_atomic_ex (image, path, NULL, NULL, NULL, encoded, FALSE, FALSE, error);
}

gboolean
gimp_next_save_xcf (GimpImage    *image,
                    const gchar  *dest_path,
                    gboolean      protected_open,
                    GError      **error)
{
  g_autoptr (GFile) file = g_file_new_for_path (dest_path);

  if (! write_atomic (image, dest_path, NULL, NULL, ! protected_open, error))
    return FALSE;

  /* Publish the new association and clean point only after replacement.
   * The imported raster is never an eligible in-place save target.
   */
  gimp_image_set_imported_file (image, NULL);
  gimp_image_set_file (image, file);
  gimp_image_clean_all (image);
  return TRUE;
}

gboolean
gimp_next_export_image_ex (GimpImage    *image,
                           const gchar  *dest_path,
                           const gchar  *format,
                           gint          quality,
                           const gchar  *matte_hex,
                           gint          bit_depth,
                           gboolean      allow_overwrite_source,
                           gboolean      include_metadata,
                           goffset      *bytes,
                           GError      **error)
{
  GimpNextOutput options = { dest_path, format, quality, matte_hex, bit_depth, 1.0,
                             gimp_image_get_width (image), gimp_image_get_height (image), 0,
                             include_metadata };

  if (! write_atomic_ex (image, dest_path, &options, NULL, NULL, NULL, FALSE, allow_overwrite_source, error))
    return FALSE;
  if (bytes)
    *bytes = options.bytes;
  return TRUE;
}

gboolean
gimp_next_export_image (GimpImage    *image,
                        const gchar  *dest_path,
                        const gchar  *format,
                        gint          quality,
                        const gchar  *matte_hex,
                        gint          bit_depth,
                        goffset      *bytes,
                        GError      **error)
{
  return gimp_next_export_image_ex (image, dest_path, format, quality, matte_hex, bit_depth,
                                    FALSE, TRUE, bytes, error);
}

GimpLayer *
gimp_next_find_layer_by_name (GimpImage   *image,
                              const gchar *name)
{
  /* GimpItemTree indexes all descendants recursively when adding a group. */
  return gimp_image_get_layer_by_name (image, name);
}

GimpNextOpacity *
gimp_next_opacity_begin (GimpLayer *layer)
{
  GimpNextOpacity *gesture = g_new (GimpNextOpacity, 1);

  gesture->layer = g_object_ref (layer);
  gesture->baseline = gimp_layer_get_opacity (layer);
  return gesture;
}

void
gimp_next_opacity_update (GimpNextOpacity *gesture,
                          gdouble          opacity)
{
  gimp_layer_set_opacity (gesture->layer, opacity, FALSE);
  gimp_image_flush (gimp_item_get_image (GIMP_ITEM (gesture->layer)));
}

static void
opacity_end (GimpNextOpacity *gesture,
             gboolean         commit)
{
  GimpLayer *layer = gesture->layer;
  gdouble    final = gimp_layer_get_opacity (layer);

  gimp_layer_set_opacity (layer, gesture->baseline, FALSE);
  if (commit && final != gesture->baseline)
    gimp_layer_set_opacity (layer, final, TRUE);
  gimp_image_flush (gimp_item_get_image (GIMP_ITEM (layer)));
  g_object_unref (layer);
  g_free (gesture);
}

void
gimp_next_opacity_cancel (GimpNextOpacity *gesture)
{
  opacity_end (gesture, FALSE);
}

void
gimp_next_opacity_commit (GimpNextOpacity *gesture)
{
  opacity_end (gesture, TRUE);
}

static void
paint_free (GimpNextPaint *tx)
{
  g_clear_pointer (&tx->textured, gimp_temp_buf_unref);
  g_object_unref (tx->core);
  g_object_unref (tx->options);
  g_list_free_full (tx->drawables, g_object_unref);
  g_free (tx);
}

GimpNextPaint *
gimp_next_paint_begin (GimpNextSession   *session,
                       GimpImage         *image,
                       GimpDrawable      *drawable,
                       gdouble            brush_size,
                       gdouble            hardness,
                       gboolean           pressure_to_opacity,
                       const GimpCoords  *first_coords,
                       GError           **error)
{
  return gimp_next_paint_begin_with_color (session, image, drawable,
                                           brush_size, hardness, pressure_to_opacity,
                                           "#ff00ff", first_coords, error);
}

GimpNextPaint *
gimp_next_paint_begin_with_color (GimpNextSession   *session,
                                  GimpImage         *image,
                                  GimpDrawable      *drawable,
                                  gdouble            brush_size,
                                  gdouble            hardness,
                                  gboolean           pressure_to_opacity,
                                  const gchar       *color_hex,
                                  const GimpCoords  *first_coords,
                                  GError           **error)
{
  return gimp_next_paint_begin_tool (session, image, drawable, GIMP_NEXT_BRUSH,
                                     brush_size, hardness, pressure_to_opacity,
                                     color_hex, first_coords, error);
}

static void
align_pencil (GimpCoords *coords)
{
  coords->x = floor (coords->x) + 0.5;
  coords->y = floor (coords->y) + 0.5;
}

GimpNextPaint *
gimp_next_paint_begin_tool (GimpNextSession   *session,
                            GimpImage         *image,
                            GimpDrawable      *drawable,
                            GimpNextPaintTool  tool,
                            gdouble            brush_size,
                            gdouble            hardness,
                            gboolean           pressure_to_opacity,
                            const gchar       *color_hex,
                            const GimpCoords  *first_coords,
                            GError           **error)
{
  return gimp_next_paint_begin_source (session, image, drawable, tool, NULL,
                                       brush_size, hardness, pressure_to_opacity,
                                       color_hex, first_coords, error);
}

GimpNextPaint *
gimp_next_paint_begin_source (GimpNextSession           *session,
                              GimpImage                 *image,
                              GimpDrawable              *drawable,
                              GimpNextPaintTool          tool,
                              const GimpNextPaintSource *source,
                              gdouble                    brush_size,
                              gdouble                    hardness,
                              gboolean                   pressure_to_opacity,
                              const gchar               *color_hex,
                              const GimpCoords          *first_coords,
                              GError                   **error)
{
  return gimp_next_paint_begin_ex (session, image, drawable, tool, source,
                                   brush_size, hardness, pressure_to_opacity,
                                   color_hex, first_coords, NULL, error);
}

/* The ABR samples are coverage values, independent of foreground color.
 * Install them as a native grayscale brush so GIMP handles interpolation,
 * subpixel position, masks, symmetry replicas and the stroke undo buffer. */
static GimpData *
sampled_brush (const GimpNextPaintExtra *preset)
{
  GimpBrush *brush = g_object_new (GIMP_TYPE_BRUSH,
                                   "name", "Sampled tip",
                                   "mime-type", "application/x-photoshop-abr", NULL);
  brush->priv->mask = gimp_temp_buf_new (preset->width, preset->height, babl_format ("Y u8"));
  memcpy (gimp_temp_buf_get_data (brush->priv->mask), g_bytes_get_data (preset->mask, NULL),
          (gsize) preset->width * preset->height);
  brush->priv->spacing = MAX (1, round (100.0 * preset->spacing));
  brush->priv->x_axis.x = preset->width * 0.5;
  brush->priv->y_axis.y = preset->height * 0.5;
  return GIMP_DATA (brush);
}

/* Texture is sampled in canvas coordinates or in a moving second tip.
 * Both planes share the same retained preset allocation for symmetry replay. */
static const GimpTempBuf *
texture_dab (const GimpTempBuf *mask, const GimpCoords *coords, gpointer data)
{
  GimpNextPaint *tx = data;
  GimpNextPaintExtra *t = &tx->texture;
  const guint8 *texture = (const guint8 *) g_bytes_get_data (t->mask, NULL) + t->width * t->height;
  const Babl *format = gimp_temp_buf_get_format (mask);
  gint w = gimp_temp_buf_get_width (mask), h = gimp_temp_buf_get_height (mask);
  const guchar *src = gimp_temp_buf_get_data (mask);
  gboolean bytes = format == babl_format ("Y u8");
  gfloat *dst;
  gdouble phase = tx->core->pixel_dist / MAX (1.0,tx->diameter);
  gdouble dx = t->texture_fixed ? floor (coords->x) - (w >> 1) : w * t->texture_motion * sin (phase * 3.7);
  gdouble dy = t->texture_fixed ? floor (coords->y) - (h >> 1) : h * t->texture_motion * sin (phase * 5.3);
  gdouble sx = t->texture_repeat / (t->texture_fixed ? tx->diameter : w);
  gdouble sy = t->texture_repeat / (t->texture_fixed ? tx->diameter : h);
  if (format != babl_format ("Y u8") && format != babl_format ("Y float")) return mask;
  if (tx->textured && (gimp_temp_buf_get_width (tx->textured) != w ||
                       gimp_temp_buf_get_height (tx->textured) != h))
    g_clear_pointer (&tx->textured,gimp_temp_buf_unref);
  if (! tx->textured) tx->textured = gimp_temp_buf_new (w,h,babl_format ("Y float"));
  dst = (gfloat *) gimp_temp_buf_get_data (tx->textured);
  for (gint y = 0; y < h; y++)
    {
      gdouble v = (y + dy) * sy;
      gint row = MIN (t->texture_height-1,(gint) ((v - floor (v)) * t->texture_height)) * t->texture_width;
      for (gint x = 0; x < w; x++)
        {
          gdouble u = (x + dx) * sx;
          gint col = MIN (t->texture_width-1,(gint) ((u - floor (u)) * t->texture_width));
          gfloat coverage = bytes ? src[y*w+x] / 255.f : ((const gfloat *) src)[y*w+x];
          dst[y*w+x] = coverage * (1.0 - t->texture_depth * (1.0 - texture[row+col] / 255.0));
        }
    }
  return tx->textured;
}

static void
pressure_response (GimpDynamics *dynamics, GimpDynamicsOutputType kind,
                   gdouble minimum, gdouble midpoint)
{
  GimpDynamicsOutput *output = gimp_dynamics_get_output (dynamics, kind);
  GimpCurve *curve;

  if (minimum == 0 && midpoint == 50) return;
  g_object_get (output, "pressure-curve", &curve, NULL);
  gimp_curve_reset (curve, TRUE);
  gimp_curve_move_point (curve, 0, minimum / 100.);
  gimp_curve_add_point (curve, 0.5, (minimum + (100. - minimum) * midpoint / 100.) / 100.);
  g_object_unref (curve);
}

static void
configure_dynamics (GimpDynamics *dynamics, GimpDynamicsOutputType kind,
                    gboolean pressure, gdouble jitter)
{
  GimpDynamicsOutput *output = gimp_dynamics_get_output (dynamics, kind);

  if (jitter > 0)
    {
      GimpCurve *curve;
      g_object_get (output, "random-curve", &curve, NULL);
      gimp_curve_reset (curve, TRUE);
      gimp_curve_move_point (curve, 0, 1.0 - jitter / 100.0);
      g_object_unref (curve);
    }
  g_object_set (output, "use-pressure", pressure, "use-random", jitter > 0, NULL);
}

GimpNextPaint *
gimp_next_paint_begin_ex     (GimpNextSession           *session,
                              GimpImage                 *image,
                              GimpDrawable              *drawable,
                              GimpNextPaintTool          tool,
                              const GimpNextPaintSource *source,
                              gdouble                    brush_size,
                              gdouble                    hardness,
                              gboolean                   pressure_to_opacity,
                              const gchar               *color_hex,
                              const GimpCoords          *first_coords,
                              const GimpNextPaintExtra  *extra,
                              GError                   **error)
{
  GimpNextPaint *tx;
  GimpPaintInfo *info;
  GimpCoords     start;
  const gchar   *identifier = "gimp-paintbrush";
  const gchar   *label = "Pressure stroke";
  GimpContext   *context;
  GimpData      *brush;
  GimpDynamics  *dynamics;
  GeglColor     *color;
  gdouble        stroke_opacity = 1.0;
  GimpTransferMode dodge_mode = GIMP_TRANSFER_MIDTONES;
  gdouble        dodge_exposure = 50.0;
  gdouble        smudge_rate = 50.0;
  gboolean       preset = extra && extra->spacing > 0;
  gdouble        aspect = 0.0;

  if (preset)
    {
      /* Bitmap transforms compress one axis linearly. Generated tips use
       * the major-to-minor ratio instead, mapped from 1..20 to 0..20. */
      aspect = extra->mask ? (1.0 - extra->roundness / 100.0) * 20.0
                           : (100.0 / extra->roundness - 1.0) * 20.0 / 19.0;
      if (extra->mask) hardness = 1.0;
    }

  if (extra)
    {
      if (extra->explicit_opacity)
        stroke_opacity = CLAMP (extra->opacity, 0.0, 1.0);
      else if (extra->opacity > 0.0)
        stroke_opacity = CLAMP (extra->opacity, 0.0, 1.0);
      if (extra->dodge_range == 0)
        dodge_mode = GIMP_TRANSFER_SHADOWS;
      else if (extra->dodge_range == 2)
        dodge_mode = GIMP_TRANSFER_HIGHLIGHTS;
      else
        dodge_mode = GIMP_TRANSFER_MIDTONES;
      if (extra->exposure > 0.0)
        dodge_exposure = CLAMP (extra->exposure, 1.0, 100.0);
      if (extra->rate >= 0.0)
        smudge_rate = CLAMP (extra->rate, 0.0, 100.0);
    }

  /* GimpLayerMask's virtual check delegates to its owner. Also honor a
   * lock set directly on the mask, before allocating any stroke state.
   */
  if (gimp_next_target_locked (GIMP_ITEM (drawable)))
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_TARGET_LOCKED,
                   "Content locked: %s", gimp_object_get_name (drawable));
      return NULL;
    }

  if (! gimp_item_is_attached (GIMP_ITEM (drawable)) ||
      gimp_item_get_image (GIMP_ITEM (drawable)) != image ||
      image->gimp != session->gimp || ! first_coords ||
      ! (brush_size >= 1.0 && brush_size <= GIMP_BRUSH_MAX_SIZE) ||
      ! (hardness >= 0.0 && hardness <= 1.0))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Invalid paint target, coordinates or brush geometry");
      return NULL;
    }

  if (! color_hex || color_hex[0] != '#' || strlen (color_hex) != 7 ||
      strspn (color_hex + 1, "0123456789abcdefABCDEF") != 6)
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Expected a #RRGGBB brush color");
      return NULL;
    }

  start = *first_coords;
  if (tool == GIMP_NEXT_PENCIL)
    {
      identifier = "gimp-pencil";
      label = "Pencil";
      hardness = 1.0;
      align_pencil (&start);
    }
  else if (tool == GIMP_NEXT_ERASER)
    {
      identifier = "gimp-eraser";
      label = "Eraser";
    }
  else if (tool == GIMP_NEXT_DODGE || tool == GIMP_NEXT_BURN)
    {
      identifier = "gimp-dodge-burn";
      label = tool == GIMP_NEXT_DODGE ? "Dodge" : "Burn";
    }
  else if (tool == GIMP_NEXT_SMUDGE)
    {
      identifier = "gimp-smudge";
      label = "Smudge";
    }
  else if (tool == GIMP_NEXT_CLONE || tool == GIMP_NEXT_HEAL)
    {
      if (! source || ! source->drawable ||
          gimp_item_get_image (GIMP_ITEM (source->drawable)) != image ||
          ! gimp_item_is_attached (GIMP_ITEM (source->drawable)))
        {
          g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                               "Expected a source drawable in this image");
          return NULL;
        }
      identifier = tool == GIMP_NEXT_CLONE ? "gimp-clone" : "gimp-heal";
      label = tool == GIMP_NEXT_CLONE ? "Clone" : "Heal";
    }
  info = GIMP_PAINT_INFO (gimp_container_get_child_by_name (session->gimp->paint_info_list,
                                                            identifier));
  if (! info)
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                   "Paint tool %s is not registered", identifier);
      return NULL;
    }

  tx = g_new0 (GimpNextPaint, 1);
  tx->drawables = g_list_prepend (NULL, g_object_ref (drawable));
  /* Use the registered core and its matching options subclass together. */
  tx->core = g_object_new (info->paint_type, "undo-desc", label, NULL);
  if (extra && extra->rgb_component_mask)
    tx->core->component_mask = extra->rgb_component_mask;
  tx->options = gimp_paint_options_new (info);
  context = GIMP_CONTEXT (tx->options);

  brush = preset && extra->mask ? sampled_brush (extra) :
          gimp_brush_generated_new ("M1 circle", GIMP_BRUSH_GENERATED_CIRCLE,
                                    MIN (brush_size / 2, GIMP_BRUSH_GENERATED_MAX_RADIUS),
                                    2, hardness, 1.0, 0.0);
  dynamics = GIMP_DYNAMICS (gimp_dynamics_new (context, "M1 pressure"));
  configure_dynamics (dynamics, GIMP_DYNAMICS_OUTPUT_OPACITY, pressure_to_opacity,
                      preset ? extra->opacity_jitter : 0.0);
  if (preset)
    {
      configure_dynamics (dynamics, GIMP_DYNAMICS_OUTPUT_SIZE, extra->pressure_size, extra->size_jitter);
      pressure_response (dynamics, GIMP_DYNAMICS_OUTPUT_SIZE, extra->size_min, extra->size_mid);
      pressure_response (dynamics, GIMP_DYNAMICS_OUTPUT_OPACITY, extra->opacity_min, extra->opacity_mid);
      if (extra->tilt_angle)
        g_object_set (gimp_dynamics_get_output (dynamics, GIMP_DYNAMICS_OUTPUT_ANGLE),
                      "use-tilt", TRUE, NULL);
      if (extra->tilt_size)
        g_object_set (gimp_dynamics_get_output (dynamics, GIMP_DYNAMICS_OUTPUT_SIZE),
                      "use-tilt", TRUE, NULL);
    }
  if (GIMP_IS_SMUDGE (tx->core) && extra && extra->load_length > 0)
    {
      /* Fade the fresh pigment by actual dab travel. Pickup remains active. */
      g_object_set (gimp_dynamics_get_output (dynamics,GIMP_DYNAMICS_OUTPUT_FLOW),
                    "use-fade", TRUE, NULL);
      g_object_set (tx->options, "fade-length", extra->load_length,
                    "fade-reverse", TRUE, "fade-repeat", GIMP_REPEAT_NONE, NULL);
    }
  if (GIMP_IS_ERASER (tx->core))
    {
      /* GimpEraser uses ERASE on RGBA, background paint on a mask. */
      color = gegl_color_new ("black");
      gimp_context_set_background (context, color);
    }
  else
    {
      color = gegl_color_new (color_hex);
      gimp_context_set_foreground (context, color);
    }
  gimp_context_set_opacity (context, stroke_opacity);
  gimp_context_set_paint_mode (context, GIMP_LAYER_MODE_NORMAL);
  gimp_context_set_brush (context, GIMP_BRUSH (brush));
  gimp_context_set_dynamics (context, dynamics);
  g_object_set (tx->options,
                "brush-size",       brush_size,
                "brush-hardness",   hardness,
                "brush-spacing",    preset ? extra->spacing : 0.1,
                "brush-angle",      preset ? remainder (extra->angle, 360.0) : 0.0,
                "brush-aspect-ratio", aspect,
                "application-mode", GIMP_PAINT_CONSTANT,
                "dynamics-enabled", TRUE,
                "use-jitter",       preset && extra->scatter > 0,
                "jitter-amount",    preset ? extra->scatter / 50.0 : 0.0,
                "use-smoothing",    FALSE,
                "expand-use",       FALSE,
                NULL);
  g_object_unref (color);
  g_object_unref (brush);
  g_object_unref (dynamics);

  if (GIMP_IS_DODGE_BURN (tx->core))
    {
      g_object_set (tx->options,
                    "type",     tool == GIMP_NEXT_DODGE ? GIMP_DODGE_BURN_TYPE_DODGE : GIMP_DODGE_BURN_TYPE_BURN,
                    "mode",     dodge_mode,
                    "exposure", dodge_exposure,
                    NULL);
    }
  else if (GIMP_IS_SMUDGE (tx->core))
    {
      g_object_set (tx->options,
                    "rate", smudge_rate,
                    "flow", extra ? extra->flow : 0.0,
                    "no-erasing", extra && extra->flow > 0,
                    NULL);
    }
  if (GIMP_IS_SOURCE_CORE (tx->core))
    {
      GList sources = { source->drawable, NULL, NULL };

      /* GimpSourceOptions copies the list. Source coordinates stay in
       * image space, since the source core subtracts drawable offsets.
       */
      g_object_set (tx->options,
                    "src-drawables", &sources,
                    "src-x", source->x, "src-y", source->y,
                    "align-mode", source->aligned ? GIMP_SOURCE_ALIGN_YES : GIMP_SOURCE_ALIGN_NO,
                    "sample-merged", source->sample_merged,
                    NULL);
      if (GIMP_IS_CLONE (tx->core))
        g_object_set (tx->options, "clone-type", GIMP_CLONE_IMAGE, NULL);
    }
  if (extra && extra->texture_width && GIMP_IS_BRUSH_CORE (tx->core))
    {
      tx->texture = *extra;
      tx->diameter = MAX (1.0,brush_size);
      GIMP_BRUSH_CORE (tx->core)->filter_dab = texture_dab;
      GIMP_BRUSH_CORE (tx->core)->filter_dab_data = tx;
    }
  if (! gimp_paint_core_start (tx->core, tx->drawables, tx->options,
                               &start, error))
    {
      paint_free (tx);
      return NULL;
    }

  tx->core->last_coords = start;
  tx->core->distance = 0.0;
  tx->core->pixel_dist = 0.0;
  gimp_paint_core_paint (tx->core, tx->drawables, tx->options, GIMP_PAINT_STATE_INIT, 0);
  gimp_paint_core_paint (tx->core, tx->drawables, tx->options, GIMP_PAINT_STATE_MOTION, 0);
  return tx;
}

void
gimp_next_paint_append (GimpNextPaint    *tx,
                        const GimpCoords *coords,
                        guint32           time_ms)
{
  GimpCoords point = *coords;

  if (GIMP_IS_PENCIL (tx->core))
    align_pencil (&point);
  tx->time = time_ms;
  gimp_paint_core_interpolate (tx->core, tx->drawables, tx->options, &point, time_ms);
}

static void
paint_end (GimpNextPaint *tx,
           gboolean       commit)
{
  GimpPaintCore *core = tx->core;
  GimpDrawable  *drawable = tx->drawables->data;

  gimp_paint_core_paint (core, tx->drawables, tx->options,
                         GIMP_PAINT_STATE_FINISH, tx->time);
  if (commit)
    gimp_paint_core_finish (core, tx->drawables, TRUE);
  else
    {
      gboolean empty = core->x1 == core->x2 || core->y1 == core->y2;

      gimp_paint_core_cancel (core, tx->drawables);
      /* In 3.2.8 only finish() releases start's selection buffer
       * reference. Canceled strokes never take that path. */
      g_clear_object (&core->mask_buffer);
      /* 3.2.8 returns before balancing start's freeze on empty strokes.
       * Never thaw someone else's freeze after a normal cancellation.
       */
      if (empty && gimp_viewable_preview_is_frozen (GIMP_VIEWABLE (drawable)))
        gimp_viewable_preview_thaw (GIMP_VIEWABLE (drawable));
    }

  gimp_paint_core_cleanup (core);
  gimp_image_flush (gimp_item_get_image (GIMP_ITEM (drawable)));
  paint_free (tx);
}

void
gimp_next_paint_cancel (GimpNextPaint *tx)
{
  paint_end (tx, FALSE);
}

void
gimp_next_paint_commit (GimpNextPaint *tx)
{
  paint_end (tx, TRUE);
}

/* Validate the entire edit before pushing undo or changing any property. */
static gboolean
validate_doubles (GeglNode            *node,
                  const gchar * const *names,
                  const gdouble       *values,
                  guint                count,
                  GError             **error)
{
  guint i;

  for (i = 0; i < count; i++)
    {
      GParamSpec *pspec = names && names[i] ? gegl_node_find_property (node, names[i]) : NULL;
      gboolean    ok = FALSE;

      if (pspec && (pspec->flags & G_PARAM_WRITABLE) && values && isfinite (values[i]))
        {
          if (G_IS_PARAM_SPEC_DOUBLE (pspec))
            ok = values[i] >= G_PARAM_SPEC_DOUBLE (pspec)->minimum &&
                 values[i] <= G_PARAM_SPEC_DOUBLE (pspec)->maximum;
          else if (G_IS_PARAM_SPEC_INT (pspec))
            ok = values[i] >= G_PARAM_SPEC_INT (pspec)->minimum &&
                 values[i] <= G_PARAM_SPEC_INT (pspec)->maximum;
          else if (G_IS_PARAM_SPEC_UINT (pspec))
            ok = values[i] >= G_PARAM_SPEC_UINT (pspec)->minimum &&
                 values[i] <= G_PARAM_SPEC_UINT (pspec)->maximum;
        }
      if (! ok)
        {
          g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                       "Invalid numeric property %s on %s",
                       names && names[i] ? names[i] : "(null)",
                       gegl_node_get_operation (node));
          return FALSE;
        }
    }
  return TRUE;
}

static void
set_doubles (GeglNode            *node,
             const gchar * const *names,
             const gdouble       *values,
             guint                count)
{
  guint i;

  for (i = 0; i < count; i++)
    {
      GParamSpec *pspec = gegl_node_find_property (node, names[i]);
      GValue      value = G_VALUE_INIT;

      if (pspec && G_IS_PARAM_SPEC_INT (pspec))
        {
          g_value_init (&value, G_TYPE_INT);
          g_value_set_int (&value, (gint) llround (values[i]));
        }
      else if (pspec && G_IS_PARAM_SPEC_UINT (pspec))
        {
          g_value_init (&value, G_TYPE_UINT);
          g_value_set_uint (&value, (guint) MAX (0, llround (values[i])));
        }
      else
        {
          g_value_init (&value, G_TYPE_DOUBLE);
          g_value_set_double (&value, values[i]);
        }
      gegl_node_set_property (node, names[i], &value);
      g_value_unset (&value);
    }
}

static GimpDrawableFilter *
filter_preview_begin (GimpNextSession     *session,
                      GimpDrawable        *drawable,
                      const gchar         *op_name,
                      const gchar         *undo_desc,
                      const gchar * const *prop_names,
                      const gdouble       *prop_doubles,
                      guint                n_props,
                      GObject             *config,
                      GError             **error)
{
  GimpImage          *image = gimp_item_get_image (GIMP_ITEM (drawable));
  GimpDrawableFilter *filter;
  GeglNode           *node;
  GError             *op_error = NULL;

  if (! image || image->gimp != session->gimp || ! op_name ||
      ! gimp_item_is_attached (GIMP_ITEM (drawable)))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Invalid filter target or operation");
      return NULL;
    }
  /* The native check requires a non-NULL error location. */
  if (! gimp_gegl_op_nde_allowed (op_name, &op_error))
    {
      g_propagate_error (error, op_error);
      return NULL;
    }

  node = gegl_node_new ();
  gegl_node_set (node, "operation", op_name, NULL);
  if (! validate_doubles (node, prop_names, prop_doubles, n_props, error))
    {
      g_object_unref (node);
      return NULL;
    }
  set_doubles (node, prop_names, prop_doubles, n_props);
  if (config)
    {
      GParamSpec *pspec = gegl_node_find_property (node, "config");

      if (! pspec || ! (pspec->flags & G_PARAM_WRITABLE) ||
          ! g_type_is_a (G_OBJECT_TYPE (config), G_PARAM_SPEC_VALUE_TYPE (pspec)))
        {
          g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                       "Invalid config for %s", op_name);
          g_object_unref (node);
          return NULL;
        }
      gegl_node_set (node, "config", config, NULL);
    }
  filter = gimp_drawable_filter_new (drawable, undo_desc, node, NULL);
  g_object_unref (node);
  if (! filter)
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                   "Cannot create filter for %s", op_name);
      return NULL;
    }

  if (! GIMP_IS_LAYER_MASK (drawable))
    {
      /* Keep the input coordinates stable when commit freezes the
       * selection as a mask. Only the output is masked. Denoise needs
       * its full neighborhood even at the selection boundary. */
      gimp_drawable_filter_set_region (filter, GIMP_FILTER_REGION_DRAWABLE);
      if (g_str_equal (op_name, "gegl:noise-reduction"))
        gimp_drawable_filter_set_clip (filter, FALSE);
    }
  gimp_drawable_filter_apply (filter, NULL);
  gimp_image_flush (image);
  return filter;
}

GimpDrawableFilter *
gimp_next_filter_preview_begin (GimpNextSession     *session,
                                GimpDrawable        *drawable,
                                const gchar         *op_name,
                                const gchar         *undo_desc,
                                const gchar * const *prop_names,
                                const gdouble       *prop_doubles,
                                guint                n_props,
                                GError             **error)
{
  return filter_preview_begin (session, drawable, op_name, undo_desc,
                               prop_names, prop_doubles, n_props, NULL, error);
}

GimpDrawableFilter *
gimp_next_filter_preview_config (GimpNextSession  *session,
                                 GimpDrawable     *drawable,
                                 const gchar      *op_name,
                                 const gchar      *undo_desc,
                                 GObject          *config,
                                 GError          **error)
{
  return filter_preview_begin (session, drawable, op_name, undo_desc,
                               NULL, NULL, 0, config, error);
}

gboolean
gimp_next_filter_preview_update_doubles (GimpDrawableFilter  *filter,
                                         const gchar * const *prop_names,
                                         const gdouble       *prop_doubles,
                                         guint                n_props,
                                         GError             **error)
{
  GimpDrawable *drawable = gimp_drawable_filter_get_drawable (filter);
  GeglNode     *node = gimp_drawable_filter_get_operation (filter);

  if (! validate_doubles (node, prop_names, prop_doubles, n_props, error))
    return FALSE;

  set_doubles (node, prop_names, prop_doubles, n_props);
  gimp_drawable_filter_apply (filter, NULL);
  gimp_image_flush (gimp_item_get_image (GIMP_ITEM (drawable)));
  return TRUE;
}

void
gimp_next_filter_preview_abort (GimpDrawableFilter *filter)
{
  GimpDrawable *drawable = gimp_drawable_filter_get_drawable (filter);

  gimp_drawable_filter_abort (filter);
  gimp_image_flush (gimp_item_get_image (GIMP_ITEM (drawable)));
}

gboolean
gimp_next_filter_commit_live (GimpDrawableFilter *filter)
{
  GimpDrawable *drawable = gimp_drawable_filter_get_drawable (filter);
  GimpImage    *image = gimp_item_get_image (GIMP_ITEM (drawable));

  /* Upstream GIMP does not serialize NDE filter stacks on layer masks in XCF;
   * merge destructively into the mask buffer (matching gimpfiltertool.c) so the
   * result persists across XCF/PSD saves with a single native undo entry.
   */
  if (GIMP_IS_LAYER_MASK (drawable))
    {
      if (! gimp_image_undo_is_enabled (image))
        {
          gimp_next_filter_preview_abort (filter);
          return FALSE;
        }
      if (! gimp_drawable_has_filter (drawable, GIMP_FILTER (filter)))
        gimp_drawable_filter_apply (filter, NULL);
      if (! gimp_drawable_filter_commit (filter, FALSE, NULL, FALSE))
        {
          gimp_next_filter_preview_abort (filter);
          return FALSE;
        }
      gimp_image_flush (image);
      return TRUE;
    }

  /* A push while undo is frozen dirties the image even though it fails. */
  if (! gimp_image_undo_is_enabled (image) ||
      ! gimp_image_undo_push_filter_add (image, gimp_object_get_name (filter),
                                         drawable, filter))
    {
      gimp_next_filter_preview_abort (filter);
      return FALSE;
    }
  if (! gimp_drawable_has_filter (drawable, GIMP_FILTER (filter)))
    gimp_drawable_filter_apply (filter, NULL);

  /* Non-destructive commit never merges. XCF skips effects with no mask. */
  if (! gimp_drawable_filter_commit (filter, TRUE, NULL, FALSE))
    return FALSE;
  gimp_drawable_filter_layer_mask_freeze (filter);
  gimp_image_flush (image);
  return TRUE;
}

gboolean
gimp_next_filter_remove (GimpDrawableFilter *filter)
{
  GimpDrawable *drawable = gimp_drawable_filter_get_drawable (filter);
  GimpImage    *image = gimp_item_get_image (GIMP_ITEM (drawable));

  /* Match the filter editor. Undo needs the filter's original stack index,
   * and abort disconnects the filter and invalidates the drawable.
   */
  if (! gimp_image_undo_is_enabled (image) ||
      ! gimp_image_undo_push_filter_remove (image, "Remove filter", drawable, filter))
    return FALSE;

  gimp_drawable_filter_abort (filter);
  return TRUE;
}

gboolean
gimp_next_filter_revise_doubles (GimpDrawableFilter  *filter,
                                 const gchar * const *prop_names,
                                 const gdouble       *prop_doubles,
                                 guint                n_props,
                                 GError             **error)
{
  GimpDrawable *drawable = gimp_drawable_filter_get_drawable (filter);
  GimpImage    *image = gimp_item_get_image (GIMP_ITEM (drawable));
  GeglNode     *node = gimp_drawable_filter_get_operation (filter);

  if (! validate_doubles (node, prop_names, prop_doubles, n_props, error))
    return FALSE;
  if (! n_props)
    return TRUE;
  if (! gimp_image_undo_is_enabled (image) ||
      ! gimp_drawable_has_filter (drawable, GIMP_FILTER (filter)) ||
      ! gimp_image_undo_push_filter_modified (image, gimp_object_get_name (filter),
                                              drawable, filter))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                           "Cannot record a live filter revision");
      return FALSE;
    }
  set_doubles (node, prop_names, prop_doubles, n_props);
  gimp_drawable_filter_apply (filter, NULL);
  gimp_image_flush (image);
  return TRUE;
}

void
gimp_next_projection_read_rgba8 (GimpImage           *image,
                                 const GeglRectangle *rect,
                                 guchar              *out_buf,
                                 gint                 out_stride)
{
  gimp_next_projection_read_rgba8_scaled (image, rect, 1.0, out_buf, out_stride);
}

typedef struct
{
  GimpColorProfile         *src_profile;
  GimpColorProfile         *sim_profile;
  GimpColorRenderingIntent  sim_intent;
  gboolean                  sim_bpc;
  const Babl               *src_format;
  const Babl               *dst_format;
  GimpColorTransform       *transform;
} GimpNextDisplayColor;

static void
display_color_free (gpointer data)
{
  GimpNextDisplayColor *dc = data;

  g_clear_object (&dc->src_profile);
  g_clear_object (&dc->sim_profile);
  g_clear_object (&dc->transform);
  g_free (dc);
}

/* ICC input channels must match the profile. In particular LCMS rejects
 * an RGBA transform for a grayscale image even if R, G and B are equal. */
static const Babl *
color_input_format (GimpImage *image)
{
  if (gimp_image_get_base_type (image) == GIMP_GRAY)
    {
      GimpColorProfile *profile = gimp_image_get_color_profile (image);

      if (! profile)
        profile = gimp_image_get_builtin_color_profile (image);
      return babl_format (gimp_color_profile_is_linear (profile) ? "YA float" : "Y'A float");
    }
  return babl_format ("R'G'B'A float");
}

static GimpColorTransform *
get_display_srgb_transform (GimpImage   *image,
                            const Babl  *src_format,
                            const Babl  *dst_format,
                            gboolean     allow_proof)
{
  GimpColorProfile         *src = gimp_image_get_color_profile (image);
  GimpColorProfile         *sim = allow_proof ? gimp_image_get_simulation_profile (image) : NULL;
  GimpColorRenderingIntent  sim_intent = sim ? gimp_image_get_simulation_intent (image) :
                                         GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC;
  gboolean                  sim_bpc = sim ? gimp_image_get_simulation_bpc (image) : TRUE;
  const gchar              *cache_key = allow_proof ? "gimp-next-display-srgb" : "gimp-next-export-srgb";
  GimpNextDisplayColor     *cached;
  GimpColorProfile         *dst;
  GimpColorTransform       *transform;

  if (! src && sim)
    src = gimp_image_get_builtin_color_profile (image);
  if (! src)
    return NULL;

  cached = g_object_get_data (G_OBJECT (image), cache_key);
  if (cached &&
      cached->src_profile == src &&
      cached->sim_profile == sim &&
      cached->sim_intent == sim_intent &&
      cached->sim_bpc == sim_bpc &&
      cached->src_format == src_format &&
      cached->dst_format == dst_format)
    return cached->transform;

  dst = gimp_color_profile_new_rgb_srgb ();
  if (! sim && gimp_color_profile_is_equal (src, dst))
    {
      g_object_unref (dst);
      return NULL;
    }

  if (sim)
    {
      GimpColorTransformFlags flags =
        (sim_bpc ? GIMP_COLOR_TRANSFORM_FLAGS_BLACK_POINT_COMPENSATION : 0) |
        (dst_format == babl_format ("R'G'B'A float") ? GIMP_COLOR_TRANSFORM_FLAGS_NOOPTIMIZE : 0);
      transform = gimp_color_transform_new_proofing (
        src, src_format, dst, dst_format, sim, sim_intent,
        GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC, flags);
    }
  else
    {
      transform = gimp_color_transform_new (src, src_format, dst, dst_format,
                                            GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC,
                                            GIMP_COLOR_TRANSFORM_FLAGS_BLACK_POINT_COMPENSATION |
                                            (dst_format == babl_format ("R'G'B'A float") ?
                                             GIMP_COLOR_TRANSFORM_FLAGS_NOOPTIMIZE : 0));
    }
  g_object_unref (dst);
  if (! transform)
    return NULL;

  cached = g_new0 (GimpNextDisplayColor, 1);
  cached->src_profile = g_object_ref (src);
  cached->sim_profile = sim ? g_object_ref (sim) : NULL;
  cached->sim_intent = sim_intent;
  cached->sim_bpc = sim_bpc;
  cached->src_format = src_format;
  cached->dst_format = dst_format;
  cached->transform = transform;
  g_object_set_data_full (G_OBJECT (image), cache_key, cached, display_color_free);
  return transform;
}

static GList *
hide_inspected_masks (GimpImage *image)
{
  GList *layers = gimp_image_get_layer_list (image);
  GList *shown = NULL;
  GList *iter;

  /* Mask inspection changes the projection. Suppress it only for the
   * synchronous copy, including on nested layers, without pushing undo.
   */
  for (iter = layers; iter; iter = iter->next)
    if (gimp_layer_get_mask (iter->data) && gimp_layer_get_show_mask (iter->data))
      {
        shown = g_list_prepend (shown, iter->data);
        gimp_layer_set_show_mask (iter->data, FALSE, FALSE);
      }
  g_list_free (layers);
  return shown;
}

static void
restore_inspected_masks (GList *shown)
{
  GList *iter;

  for (iter = shown; iter; iter = iter->next)
    gimp_layer_set_show_mask (iter->data, TRUE, FALSE);
  g_list_free (shown);
}

static GeglBuffer *
export_projection (GimpImage           *image,
                   gint                 bit_depth,
                   const GeglRectangle *bounds,
                   gboolean             preserve_profile)
{
  GimpPickable       *projection = GIMP_PICKABLE (gimp_image_get_projection (image));
  GeglRectangle       canvas = { 0, 0, gimp_image_get_width (image), gimp_image_get_height (image) };
  GeglRectangle       src, dest;
  const gchar        *base_fmt = bit_depth == 32 ? "RGBA float" :
                                 bit_depth == 16 ? "R'G'B'A u16" : "R'G'B'A u8";
  /* The encoders produce RGB. Convert gray to sRGB instead of attaching
   * a one-channel profile to a three-channel file. */
  GimpColorProfile   *profile = preserve_profile && gimp_image_get_base_type (image) != GIMP_GRAY
                              ? gimp_image_get_color_profile (image) : NULL;
  const Babl         *space = profile
                                ? gimp_color_profile_get_space (profile,
                                                                GIMP_COLOR_RENDERING_INTENT_RELATIVE_COLORIMETRIC,
                                                                NULL)
                                : NULL;
  const Babl         *format = space ? babl_format_with_space (base_fmt, space)
                                     : babl_format (base_fmt);
  GimpColorTransform *transform = (bit_depth == 32 || space != NULL) ? NULL :
                                  get_display_srgb_transform (image, color_input_format (image),
                                                              format, FALSE);
  GeglBuffer         *pixels;
  GeglBuffer         *source;
  GList              *shown;

  /* Convert only the requested region. Leave transparent padding where
   * the request extends beyond an isolated layer's canvas.
   */
  if (! bounds)
    bounds = &canvas;
  pixels = gegl_buffer_new (GEGL_RECTANGLE (0, 0, bounds->width, bounds->height), format);
  if (! gegl_rectangle_intersect (&src, &canvas, bounds))
    return pixels;
  dest = src;
  dest.x -= bounds->x;
  dest.y -= bounds->y;

  shown = hide_inspected_masks (image);
  gimp_image_flush (image);
  gimp_pickable_flush (projection);
  source = gimp_pickable_get_buffer (projection);
  if (transform)
    gimp_color_transform_process_buffer (transform, source, &src, pixels, &dest);
  else
    gegl_buffer_copy (source, &src, GEGL_ABYSS_NONE, pixels, &dest);

  restore_inspected_masks (shown);
  return pixels;
}

guint64
gimp_next_histogram (GimpImage *image,
                     GimpLayer *layer,
                     gint       bins,
                     guint64    counts[4][256])
{
  GList              *shown = hide_inspected_masks (image);
  GimpPickable       *source = layer ? GIMP_PICKABLE (layer) :
                               GIMP_PICKABLE (gimp_image_get_projection (image));
  GeglBuffer         *buffer;
  GeglRectangle       rect;
  GeglBufferIterator *iter;
  const Babl         *format;
  guint64             total = 0;

  gimp_image_flush (image);
  gimp_pickable_flush (source);
  buffer = gimp_pickable_get_buffer (source);
  rect = layer ? *gegl_buffer_get_extent (buffer) :
         *GEGL_RECTANGLE (0, 0, gimp_image_get_width (image), gimp_image_get_height (image));
  format = babl_format_with_space ("R'G'B'A float", gegl_buffer_get_format (buffer));
  iter = gegl_buffer_iterator_new (buffer, &rect, 0, format, GEGL_ACCESS_READ, GEGL_ABYSS_NONE, 1);
  while (gegl_buffer_iterator_next (iter))
    {
      const gfloat *p = iter->items[0].data;
      gint          i;

      for (i = 0; i < iter->length; i++, p += 4)
        if (p[3] > 0)
          {
            gint c, value = 0;

            for (c = 0; c < 3; c++)
              {
                gint index = p[c] > 0 ? MIN (p[c], 1.0f) * bins : 0;

                index = MIN (index, bins - 1);
                counts[c][index]++;
                value = MAX (value, index);
              }
            counts[3][value]++;
            total++;
          }
    }
  restore_inspected_masks (shown);
  return total;
}

void
gimp_next_sample_color (GimpImage *image,
                        GimpLayer *layer,
                        gint       x,
                        gint       y,
                        gint       radius,
                        gfloat     document[4],
                        gfloat     srgb[4])
{
  const Babl         *format = babl_format ("R'G'B'A float");
  const Babl         *input = gimp_image_get_color_profile (image) ? color_input_format (image) : format;
  const gint          channels = babl_format_get_n_components (input);
  GimpColorTransform *transform;
  GList              *shown = NULL;
  GeglBuffer         *source;
  GeglRectangle       rect;
  gint                size = 2 * radius + 1;
  gdouble             sum[4] = { 0 };
  gfloat              pixels[2 * GIMP_NEXT_MAX_SAMPLE_RADIUS + 1]
                            [(2 * GIMP_NEXT_MAX_SAMPLE_RADIUS + 1) * 4];
  gint                i, j, k;

  g_return_if_fail (radius >= 0 && radius <= GIMP_NEXT_MAX_SAMPLE_RADIUS);
  gegl_rectangle_intersect (&rect, GEGL_RECTANGLE (x - radius, y - radius, size, size),
                            GEGL_RECTANGLE (0, 0, gimp_image_get_width (image),
                                            gimp_image_get_height (image)));
  if (layer)
    {
      GimpItem *item = GIMP_ITEM (layer);
      gint      dx, dy;

      gimp_item_get_offset (item, &dx, &dy);
      if (x < dx || y < dy || x - dx >= gimp_item_get_width (item) ||
          y - dy >= gimp_item_get_height (item))
        {
          memset (document, 0, 4 * sizeof (gfloat));
          memset (srgb, 0, 4 * sizeof (gfloat));
          return;
        }
      rect.x -= dx;
      rect.y -= dy;
      source = gimp_drawable_get_buffer (GIMP_DRAWABLE (layer));
      gegl_rectangle_intersect (&rect, &rect, gegl_buffer_get_extent (source));
    }
  else
    {
      GimpPickable *projection = GIMP_PICKABLE (gimp_image_get_projection (image));

      shown = hide_inspected_masks (image);
      gimp_image_flush (image);
      gimp_pickable_flush (projection);
      source = gimp_pickable_get_buffer (projection);
    }

  /* Keep the source space through averaging. A bare babl format would
   * convert to sRGB on read. Bypass GEGL's stale single-pixel fast path.
   */
  gegl_buffer_get (source, GEGL_RECTANGLE (rect.x, rect.y, MAX (rect.width, 2), rect.height),
                   1.0, babl_format_with_space (babl_format_get_encoding (input), gegl_buffer_get_format (source)),
                   pixels, sizeof (pixels[0]), GEGL_ABYSS_NONE);
  restore_inspected_masks (shown);
  for (i = 0; i < rect.height; i++)
    for (j = 0; j < rect.width; j++)
      for (k = 0; k < channels; k++)
        sum[k] += pixels[i][j * channels + k];
  for (k = 0; k < channels; k++)
    document[k] = sum[k] / (rect.width * rect.height);

  transform = get_display_srgb_transform (image, input, format, FALSE);
  if (transform)
    gimp_color_transform_process_pixels (transform, input, document, format, srgb, 1);
  if (channels == 2)
    {
      document[3] = document[1];
      document[1] = document[2] = document[0];
    }
  if (! transform)
    memcpy (srgb, document, 4 * sizeof (gfloat));
}

/* The GEGL JPEG sink can terminate the entire worker on a write failure.
 * Use libjpeg's recoverable error path and GIMP's existing ICC writer.
 * Keep mutable encoder state off the stack across longjmp(). */
typedef struct
{
  struct jpeg_error_mgr       errors;
  struct jpeg_compress_struct encoder;
  jmp_buf                     jump;
  gchar                       message[JMSG_LENGTH_MAX];
} JpegWriter;

static void
jpeg_write_failed (j_common_ptr info)
{
  JpegWriter *writer = (JpegWriter *) info->err;

  info->err->format_message (info, writer->message);
  longjmp (writer->jump, 1);
}

static gboolean
write_jpeg (GFile          *stage,
            GeglBuffer     *pixels,
            GimpNextOutput *options,
            gdouble         res_x,
            gdouble         res_y,
            GError        **error)
{
  g_autofree JpegWriter *writer = g_new0 (JpegWriter, 1);
  j_compress_ptr         enc = &writer->encoder;
  const GeglRectangle   *extent = gegl_buffer_get_extent (pixels);
  const Babl            *format = babl_format_with_space ("R'G'B'A u8", gegl_buffer_get_format (pixels));
  g_autofree guchar     *row = g_malloc_n (extent->width, 4);
  GeglColor             *color;
  guchar                 matte[4];
  gint                   icc_len = 0;
  const gchar           *icc = babl_space_get_icc (babl_format_get_space (format), &icc_len);
  FILE                  *file = g_fopen (g_file_peek_path (stage), "wb");

  if (! file)
    {
      g_set_error (error, G_FILE_ERROR, g_file_error_from_errno (errno),
                   "Cannot open JPEG output: %s", g_strerror (errno));
      return FALSE;
    }
  color = gegl_color_new (options->matte_hex);
  gegl_color_get_pixel (color, format, matte);
  g_object_unref (color);
  enc->err = jpeg_std_error (&writer->errors);
  writer->errors.error_exit = jpeg_write_failed;
  if (setjmp (writer->jump))
    {
      jpeg_destroy_compress (enc);
      fclose (file);
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                   "Cannot write JPEG: %s", writer->message);
      return FALSE;
    }

  jpeg_create_compress (enc);
  jpeg_stdio_dest (enc, file);
  enc->image_width = extent->width;
  enc->image_height = extent->height;
  enc->input_components = 3;
  enc->in_color_space = JCS_RGB;
  jpeg_set_defaults (enc);
  jpeg_set_quality (enc, options->quality, TRUE);
  enc->density_unit = 1;
  enc->X_density = CLAMP (round (res_x), 1, 65535);
  enc->Y_density = CLAMP (round (res_y), 1, 65535);
  enc->comp_info[0].h_samp_factor = enc->comp_info[0].v_samp_factor = 1;
  jpeg_simple_progression (enc);
  jpeg_start_compress (enc, TRUE);
  if (icc && icc_len > 0)
    jpeg_icc_write_profile (enc, (const guchar *) icc, icc_len);

  /* Matte and pack in one scanline, without modifying the shared render. */
  while (enc->next_scanline < enc->image_height)
    {
      GeglRectangle rect = { extent->x, extent->y + (gint) enc->next_scanline, extent->width, 1 };

      gegl_buffer_get (pixels, &rect, 1.0, format, row, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      for (gint x = 0; x < extent->width; x++)
        for (gint c = 0; c < 3; c++)
          {
            gint a = row[4 * x + 3];

            row[3 * x + c] = (row[4 * x + c] * a + matte[c] * (255 - a) + 127) / 255;
          }
      jpeg_write_scanlines (enc, &row, 1);
    }
  jpeg_finish_compress (enc);
  jpeg_destroy_compress (enc);
  if (fclose (file) != 0)
    {
      g_set_error (error, G_FILE_ERROR, g_file_error_from_errno (errno),
                   "Cannot close JPEG output: %s", g_strerror (errno));
      return FALSE;
    }
  return TRUE;
}

/* Flat RGBE is a standard Radiance layout. Use checked writes since the
 * GEGL sink warns on valid 2,2,B,E samples and ignores short writes. */
static gboolean
write_rgbe (GFile       *stage,
            GeglBuffer  *pixels,
            GError     **error)
{
  const GeglRectangle *extent = gegl_buffer_get_extent (pixels);
  g_autoptr (GFileOutputStream) file = g_file_replace (stage, NULL, FALSE, G_FILE_CREATE_NONE, NULL, error);
  g_autofree gfloat *row = g_new (gfloat, extent->width * 3);
  g_autofree guint8 *encoded = g_malloc_n (extent->width, 4);
  GOutputStream     *output;

  if (! file)
    return FALSE;
  output = G_OUTPUT_STREAM (file);
  if (! g_output_stream_printf (output, NULL, NULL, error,
                                "#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y %d +X %d\n",
                                extent->height, extent->width))
    return FALSE;
  for (gint y = 0; y < extent->height; y++)
    {
      GeglRectangle rect = { extent->x, extent->y + y, extent->width, 1 };

      gegl_buffer_get (pixels, &rect, 1.0, babl_format ("RGB float"), row,
                       GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
      for (gint x = 0; x < extent->width; x++)
        {
          const gfloat *rgb = row + 3 * x;
          guint8       *out = encoded + 4 * x;
          gfloat        peak = fmaxf (rgb[0], fmaxf (rgb[1], rgb[2]));
          gint          exponent;

          if (! isfinite (peak) || peak < 1e-32f)
            {
              memset (out, 0, 4);
              continue;
            }
          frexpf (peak, &exponent);
          exponent = MIN (127, exponent);
          for (gint c = 0; c < 3; c++)
            out[c] = MIN (255.0f, ldexpf (fmaxf (rgb[c], 0.0f), 8 - exponent));
          out[3] = exponent + 128;
        }
      if (! g_output_stream_write_all (output, encoded, (gsize) extent->width * 4, NULL, NULL, error))
        return FALSE;
    }
  return g_output_stream_close (output, NULL, error);
}

static const gchar *
encoder (GimpNextOutput *output,
         GError        **error)
{
  gboolean     jpeg = g_str_equal (output->format, "jpeg");
  gboolean     webp = g_str_equal (output->format, "webp");
  gboolean     hdr = g_str_equal (output->format, "hdr");
  const gchar *op = jpeg ? "libjpeg" : webp ? "gegl:webp-save" :
                    hdr ? "rgbe" :
                    g_str_equal (output->format, "tiff") ? "gegl:tiff-save" : "gegl:png-save";
  gint         limit = webp ? 16383 : jpeg ? 65500 : GIMP_MAX_IMAGE_SIZE;

  if (output->width > limit || output->height > limit)
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                   "Image too large for %s", output->format);
      return NULL;
    }
  if (! jpeg && ! hdr && ! gegl_has_operation (op))
    {
      g_set_error (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Missing encoder: %s", op);
      return NULL;
    }
  return op;
}

static gboolean
write_raster_copy (GimpImage       *image,
                   GFile           *stage,
                   GimpNextOutput  *options,
                   GeglBuffer      *render,
                   GError         **error)
{
  gboolean                  png = g_str_equal (options->format, "png");
  gboolean                  jpeg = g_str_equal (options->format, "jpeg");
  gboolean                  tiff = g_str_equal (options->format, "tiff");
  gboolean                  webp = g_str_equal (options->format, "webp");
  gboolean                  hdr = g_str_equal (options->format, "hdr");
  const gchar              *op = encoder (options, error);
  g_autoptr (GeglNode)      graph = gegl_node_new ();
  g_autoptr (GeglBuffer)    pixels = NULL;
  g_autoptr (GFileIOStream) stream = NULL;
  GeglNode                 *source, *sink;
  gdouble                   res_x = 300.0, res_y = 300.0;

  if (! op)
    return FALSE;
  gimp_image_get_resolution (image, &res_x, &res_y);
  pixels = render ? g_object_ref (render) :
           export_projection (image, hdr ? 32 : options->bit_depth, NULL, ! hdr);
  if (jpeg)
    {
      if (! write_jpeg (stage, pixels, options, res_x, res_y, error))
        return FALSE;
    }
  else if (hdr)
    {
      if (! write_rgbe (stage, pixels, error))
        return FALSE;
    }
  else
    {
      const Babl *original = gegl_buffer_get_format (pixels);

      /* The WebP sink requests sRGB, which otherwise converts our already
       * profile-encoded bytes a second time before we add the ICCP chunk.
       * Present the staged RGBA8 samples unchanged to the sink. */
      if (webp && ! gegl_buffer_set_format (pixels, babl_format ("R'G'B'A u8")))
        {
          g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                               "Expected 8-bit RGBA for WebP");
          return FALSE;
        }
      source = gegl_node_new_child (graph, "operation", "gegl:buffer-source", "buffer", pixels, NULL);
      sink = gegl_node_new_child (graph, "operation", op, "path", g_file_peek_path (stage), NULL);
      if (png || tiff)
        {
          gboolean has_meta = gegl_operation_find_property (op, "metadata") != NULL;
          g_autoptr (GeglMetadataStore) metadata = has_meta ? gegl_metadata_hash_new () : NULL;

          if (metadata)
            {
              if (tiff)
                gegl_metadata_set_resolution (GEGL_METADATA (metadata), GEGL_RESOLUTION_UNIT_DPI, res_x, res_y);
              else
                gegl_metadata_set_resolution (GEGL_METADATA (metadata), GEGL_RESOLUTION_UNIT_DPM,
                                              round (res_x / 0.0254), round (res_y / 0.0254));
            }
          if (tiff)
            gegl_node_set (sink, "fp", options->bit_depth == 32 ? 1 : 0,
                           "bitdepth", options->bit_depth, NULL);
          else
            gegl_node_set (sink, "compression", 6,
                           "bitdepth", options->bit_depth, NULL);
          if (metadata)
            gegl_node_set (sink, "metadata", metadata, NULL);
        }
      else
        gegl_node_set (sink, "quality", options->quality, NULL);
      gegl_node_link (source, sink);
      gegl_node_process (sink);
      if (webp)
        gegl_buffer_set_format (pixels, original);
    }

  /* Color interpretation is independent of the EXIF/XMP/IPTC preference. */
  if (webp && gimp_image_get_base_type (image) != GIMP_GRAY)
    {
      GimpColorProfile *profile = gimp_image_get_color_profile (image);

      if (profile)
        {
          gsize         icc_len = 0;
          const guint8 *icc_data = gimp_color_profile_get_icc_profile (profile, &icc_len);

          if (icc_data && icc_len > 0 &&
              ! inject_webp_icc (stage, icc_data, icc_len,
                                 gegl_buffer_get_width (pixels),
                                 gegl_buffer_get_height (pixels), error))
            return FALSE;
        }
    }

  /* Preserve EXIF / XMP / IPTC metadata (and WebP DPI) via Exiv2 without breaking ICC. */
  if (! hdr && options->include_metadata)
    {
      GimpMetadata *src_meta = gimp_image_get_metadata (image);
      gboolean      need_webp_dpi = webp && (fabs (res_x - 300.0) > 0.01 || fabs (res_y - 300.0) > 0.01);

      if (src_meta || need_webp_dpi)
        {
          g_autoptr (GimpMetadata) export_meta =
            src_meta ? gimp_metadata_duplicate (src_meta) : gimp_metadata_new ();

          if (export_meta)
            {
              gimp_metadata_set_pixel_size (export_meta,
                                            gegl_buffer_get_width (pixels),
                                            gegl_buffer_get_height (pixels));
              gimp_metadata_set_bits_per_sample (export_meta, options->bit_depth);
              gimp_metadata_set_resolution (export_meta, res_x, res_y, gimp_unit_inch ());
              G_GNUC_BEGIN_IGNORE_DEPRECATIONS
              gexiv2_metadata_try_set_orientation (GEXIV2_METADATA (export_meta),
                                                   GEXIV2_ORIENTATION_NORMAL, NULL);
              G_GNUC_END_IGNORE_DEPRECATIONS
              /* Best-effort: never fail an export if Exiv2 dislikes a malformed source tag. */
              gimp_metadata_save_to_file (export_meta, stage, NULL);
            }
        }
    }

  if (! check_raster (stage, options->format, gegl_buffer_get_extent (pixels),
                      &options->bytes, NULL, NULL, NULL, error))
    return FALSE;
  stream = g_file_open_readwrite (stage, NULL, error);
  return stream && sync_output (g_io_stream_get_output_stream (G_IO_STREAM (stream)), error) &&
         g_io_stream_close (G_IO_STREAM (stream), NULL, error);
}

/* The group projection contains children, but its own mask, opacity and
 * filters are composited by its parent stack. Give it a transparent parent
 * in a disposable image, with the target's origin at (0, 0).
 */
static GeglBuffer *
render_region (GimpImage     *image,
               GimpLayer     *layer,
               GeglRectangle  bounds,
               gint           bit_depth)
{
  if (layer)
    {
      GimpImage  *isolated = gimp_image_new_from_drawable (image->gimp, GIMP_DRAWABLE (layer));
      GimpLayer  *copy;
      GeglBuffer *pixels;
      gint        x, y;

      if (! isolated)
        return NULL;
      copy = GIMP_LAYER (gimp_container_get_child_by_index (gimp_image_get_layers (isolated), 0));
      gimp_layer_set_opacity (copy, gimp_layer_get_opacity (layer), FALSE);
      gimp_item_get_offset (GIMP_ITEM (layer), &x, &y);
      bounds.x -= x;
      bounds.y -= y;
      pixels = export_projection (isolated, bit_depth, &bounds, TRUE);
      g_object_unref (isolated);
      return pixels;
    }

  return export_projection (image, bit_depth, &bounds, TRUE);
}

static GeglBuffer *
trim_pixels (GeglBuffer *source)
{
  GeglBufferIterator *iter;
  GeglRectangle       bounds;
  GeglBuffer         *result;
  gint                left = gegl_buffer_get_width (source);
  gint                top = gegl_buffer_get_height (source);
  gint                right = -1, bottom = -1;

  /* render_region produces zero-origin RGBA float here. Inspect the
   * native tiles directly, without converting every pixel to A float.
   */
  iter = gegl_buffer_iterator_new (source, NULL, 0, gegl_buffer_get_format (source),
                                   GEGL_ACCESS_READ, GEGL_ABYSS_NONE, 1);
  while (gegl_buffer_iterator_next (iter))
    {
      const gfloat  *row = iter->items[0].data;
      GeglRectangle  roi = iter->items[0].roi;
      gint           y;

      if (roi.x >= left && roi.y >= top &&
          roi.x + roi.width <= right + 1 && roi.y + roi.height <= bottom + 1)
        continue;

      for (y = roi.y; y < roi.y + roi.height; y++, row += 4 * roi.width)
        {
          gint first, last;

          for (first = 0; first < roi.width; first++)
            if (row[4 * first + 3] > 0)
              break;
          if (first == roi.width)
            continue;
          for (last = roi.width - 1; last > first; last--)
            if (row[4 * last + 3] > 0)
              break;
          left = MIN (left, roi.x + first);
          right = MAX (right, roi.x + last);
          top = MIN (top, y);
          bottom = MAX (bottom, y);
        }
    }
  if (right < 0)
    return gegl_buffer_new (GEGL_RECTANGLE (0, 0, 1, 1), gegl_buffer_get_format (source));
  bounds = *GEGL_RECTANGLE (left, top, right - left + 1, bottom - top + 1);
  if (gegl_rectangle_equal (&bounds, gegl_buffer_get_extent (source)))
    return g_object_ref (source);
  result = gegl_buffer_new (GEGL_RECTANGLE (0, 0, bounds.width, bounds.height),
                            gegl_buffer_get_format (source));
  gegl_buffer_copy (source, &bounds, GEGL_ABYSS_NONE, result, gegl_buffer_get_extent (result));
  return result;
}

static GeglBuffer *
scale_pixels (GeglBuffer      *source,
              GimpNextOutput  *output,
              GeglSamplerType  sampler)
{
  g_autoptr (GeglNode) graph = gegl_node_new ();
  GeglRectangle        rect = { 0, 0, output->width, output->height };
  const gchar         *base_fmt = output->bit_depth == 32 ? "RGBA float" :
                                  output->bit_depth == 16 ? "R'G'B'A u16" : "R'G'B'A u8";
  const Babl          *format = g_str_equal (output->format, "hdr")
                                  ? babl_format ("RGBA float")
                                  : babl_format_with_space (base_fmt, gegl_buffer_get_format (source));
  GeglBuffer          *result = gegl_buffer_new (&rect, format);
  GeglNode            *input, *scale;

  input = gegl_node_new_child (graph, "operation", "gegl:buffer-source", "buffer", source, NULL);
  scale = gegl_node_new_child (graph, "operation", "gegl:scale-ratio",
                               "x", output->scale, "y", output->scale,
                               "sampler", sampler, NULL);
  gegl_node_link (input, scale);
  gegl_node_blit_buffer (scale, result, &rect, 0, GEGL_ABYSS_NONE);
  return result;
}

gboolean
gimp_next_estimate_export_size (GimpImage    *image,
                                const gchar  *format,
                                gint          quality,
                                const gchar  *matte_hex,
                                gint          bit_depth,
                                goffset      *bytes,
                                GError      **error)
{
  gint                   full_w = gimp_image_get_width (image);
  gint                   full_h = gimp_image_get_height (image);
  gdouble                full_px = (gdouble) full_w * (gdouble) full_h;
  gdouble                scale = 1.0;
  gint                   est_w = full_w;
  gint                   est_h = full_h;
  gboolean               hdr = g_str_equal (format, "hdr");
  g_autoptr (GeglBuffer) render = NULL;
  g_autofree gchar      *uuid = g_uuid_string_random ();
  g_autofree gchar      *tmp_name = NULL;
  g_autoptr (GFile)      stage = NULL;
  GimpNextOutput         opt = { 0 };
  gboolean               ok;

  /* Validate format dimension/depth limits against full export dimensions before subsampling. */
  opt.format = format;
  opt.quality = quality;
  opt.matte_hex = matte_hex;
  opt.bit_depth = hdr ? 32 : bit_depth;
  opt.scale = 1.0;
  opt.width = full_w;
  opt.height = full_h;
  opt.include_metadata = FALSE;

  if (! encoder (&opt, error))
    return FALSE;

  /* Fast subsampled estimate on images > 1 MP to avoid multi-second UI stalls. */
  if (full_px > 1024.0 * 1024.0)
    {
      scale = sqrt ((1024.0 * 1024.0) / full_px);
      est_w = MAX (1, (gint) llround (full_w * scale));
      est_h = MAX (1, (gint) llround (full_h * scale));
    }

  opt.scale = scale;
  opt.width = est_w;
  opt.height = est_h;

  if (scale < 0.999)
    {
      g_autoptr (GeglBuffer) src = export_projection (image, opt.bit_depth, NULL, ! hdr);
      render = scale_pixels (src, &opt, GEGL_SAMPLER_LINEAR);
    }

  tmp_name = g_strdup_printf ("%s%c.gimp-next-est-%s.%s",
                              g_get_tmp_dir (), G_DIR_SEPARATOR, uuid,
                              g_str_equal (format, "jpeg") ? "jpg" : format);
  stage = g_file_new_for_path (tmp_name);
  opt.dest_path = tmp_name;
  ok = write_raster_copy (image, stage, &opt, render, error);
  g_file_delete (stage, NULL, NULL);
  if (! ok)
    return FALSE;

  if (bytes)
    {
      if (scale < 0.999)
        {
          gdouble ratio = full_px / MAX (1.0, (gdouble) est_w * (gdouble) est_h);
          *bytes = (goffset) llround ((gdouble) opt.bytes * ratio);
        }
      else
        {
          *bytes = opt.bytes;
        }
    }
  return TRUE;
}

/* GEGL can raise a fatal warning for a corrupt IDAT stream even when
 * IHDR and IEND look valid. Probe with a tiny output before decoding
 * the original samples at native precision.
 */
static gboolean
valid_png (GFile               *file,
           const GeglRectangle *bounds)
{
  const gchar           *path = g_file_peek_path (file);
  g_autoptr (GdkPixbuf)  probe = NULL;

  if (g_file_test (path, G_FILE_TEST_IS_REGULAR) && check_raster (file, "png", bounds, NULL, NULL, NULL, NULL, NULL))
    probe = gdk_pixbuf_new_from_file_at_scale (path, 1, 1, FALSE, NULL);
  return probe != NULL;
}

gboolean
gimp_next_check_batch_dest (GimpNextSession  *session,
                            const gchar      *input_path,
                            const gchar      *dest_path,
                            GError          **error)
{
  g_autoptr (GFile) source = g_file_new_for_path (input_path);
  g_autoptr (GFile) dest = g_file_new_for_path (dest_path);
  g_autofree gchar *source_key = destination_key (source);
  g_autofree gchar *dest_key = destination_key (dest);

  /* Compare both normalized names and file identities. A temporary
   * XCF loaded from a stream may have no associated file.
   */
  if (g_str_equal (source_key, dest_key))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_SOURCE,
                           "Choose a different destination from the source file");
      return FALSE;
    }
  return check_copy_path (dest, G_FILE_TYPE_REGULAR, source, session->gimp, NULL, error);
}

GimpImage *
gimp_next_open_batch_input (GimpNextSession  *session,
                            const gchar      *input_path,
                            GError          **error)
{
  const gchar *ext = strrchr (input_path, '.');
  const gchar *format = gimp_next_raster_format (input_path);
  gboolean     xcf = ext && ! g_ascii_strcasecmp (ext, ".xcf");

  if ((! xcf && ! format) || ! g_file_test (input_path, G_FILE_TEST_IS_REGULAR))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Expected an existing XCF, PNG, JPEG, WebP or TIFF file");
      return NULL;
    }
  if (xcf)
    return gimp_next_open_xcf (session, input_path, error);
  if (g_str_equal (format, "png"))
    {
      g_autoptr (GFile) source = g_file_new_for_path (input_path);

      if (! valid_png (source, NULL))
        {
          g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Invalid PNG file");
          return NULL;
        }
    }
  return gimp_next_import_image (session, input_path, error);
}

gboolean
gimp_next_resize_export (GimpImage       *image,
                         gint             max_long_edge,
                         gboolean         dry_run,
                         GimpNextOutput  *output,
                         GError         **error)
{
  gint                   width = gimp_image_get_width (image);
  gint                   height = gimp_image_get_height (image);
  gint                   longest = MAX (width, height);
  g_autoptr (GeglBuffer) scaled = NULL;

  output->scale = MIN (1.0, (gdouble) max_long_edge / longest);
  output->width = MAX (1, (gint) llround (width * output->scale));
  output->height = MAX (1, (gint) llround (height * output->scale));
  if (! encoder (output, error))
    return FALSE;
  if (dry_run)
    return TRUE;

  /* Without resizing the writer renders the projection directly at the
   * requested depth. Otherwise keep float precision until resampling.
   */
  if (output->scale < 1.0)
    {
      g_autoptr (GeglBuffer) source = export_projection (image, 32, NULL, ! g_str_equal (output->format, "hdr"));

      scaled = scale_pixels (source, output, GEGL_SAMPLER_CUBIC);
    }
  return write_atomic (image, output->dest_path, output, scaled, FALSE, error);
}

/* Reject collisions before staging even the first output. The directory
 * identity also covers paths reached through different symlinked parents.
 */
static gboolean
recipe_destination (GimpImage   *image,
                    const gchar *path,
                    GHashTable  *seen,
                    GError     **error)
{
  g_autoptr (GFile)     file = g_file_new_for_path (path);
  g_autoptr (GFile)     parent = g_file_get_parent (file);
  g_autoptr (GFileInfo) info = NULL;
  g_autofree gchar     *key = destination_key (file);
  g_autoptr (GError)    local_error = NULL;
  const gchar          *id;

  if (! check_destination (image, file, parent, FALSE, FALSE, &local_error))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           local_error->message);
      return FALSE;
    }
  if (! g_hash_table_add (seen, g_strdup (key)))
    goto collision;
  info = g_file_query_info (parent, G_FILE_ATTRIBUTE_ID_FILE, G_FILE_QUERY_INFO_NONE, NULL, error);
  if (! info)
    return FALSE;
  id = g_file_info_get_attribute_string (info, G_FILE_ATTRIBUTE_ID_FILE);
  if (id)
    {
      g_autofree gchar *base = g_path_get_basename (key);

      if (! g_hash_table_add (seen, g_strconcat (id, "/", base, NULL)))
        goto collision;
    }
  return TRUE;

collision:
  g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                       "Output paths collide");
  return FALSE;
}

gchar *
gimp_next_capture_patch (GimpImage           *image,
                         GimpLayer           *layer,
                         const GeglRectangle *bounds,
                         const gchar         *crop_path,
                         const gchar         *mask_path,
                         GError             **error)
{
  g_autoptr (GHashTable) seen = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);
  g_autoptr (GFile)      crop_file = g_file_new_for_path (crop_path);
  g_autoptr (GFile)      mask_file = g_file_new_for_path (mask_path);
  GFile                 *source = gimp_image_get_file (image);
  g_autoptr (GeglBuffer) crop = NULL;
  g_autoptr (GeglBuffer) mask = NULL;
  g_autofree guchar     *bytes = NULL;
  g_autofree gchar      *digest = NULL;
  GimpNextOutput         png = { 0 };

  if (! source)
    source = gimp_image_get_imported_file (image);
  if (source)
    g_hash_table_add (seen, destination_key (source));
  if (! recipe_destination (image, crop_path, seen, error) ||
      ! recipe_destination (image, mask_path, seen, error) ||
      ! check_copy_path (mask_file, G_FILE_TYPE_REGULAR, crop_file, image->gimp, image, error))
    return NULL;

  crop = render_region (image, layer, *bounds, 8);
  if (! crop)
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Cannot isolate layer");
      return NULL;
    }
  bytes = g_try_malloc_n (bounds->height, (gsize) bounds->width * 4);
  if (! bytes)
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Patch too large");
      return NULL;
    }
  gegl_buffer_get (crop, gegl_buffer_get_extent (crop), 1.0, babl_format ("R'G'B'A u8"),
                   bytes, GEGL_AUTO_ROWSTRIDE, GEGL_ABYSS_NONE);
  digest = g_compute_checksum_for_data (G_CHECKSUM_SHA256, bytes,
                                        (gsize) bounds->width * bounds->height * 4);
  g_clear_pointer (&bytes, g_free);

  /* Replicate linear coverage to RGB, then label those bytes as PNG
   * samples without applying a transfer curve to the mask values.
   */
  mask = gegl_buffer_new (gegl_buffer_get_extent (crop), babl_format ("RGBA u8"));
  gegl_buffer_copy (gimp_drawable_get_buffer (GIMP_DRAWABLE (gimp_image_get_mask (image))),
                    bounds, GEGL_ABYSS_NONE, mask, gegl_buffer_get_extent (mask));
  gegl_buffer_set_format (mask, babl_format ("R'G'B'A u8"));

  png.format = "png";
  png.bit_depth = 8;
  png.width = bounds->width;
  png.height = bounds->height;
  if (! write_atomic (image, crop_path, &png, crop, FALSE, error) ||
      ! write_atomic (image, mask_path, &png, mask, FALSE, error))
    return NULL;
  return g_steal_pointer (&digest);
}

gboolean
gimp_next_save_layer_pixels (GimpImage    *image,
                             GeglBuffer   *buffer,
                             const gchar  *path,
                             gint          bit_depth,
                             const Babl   *raw_format,
                             GError      **error)
{
  GimpNextOutput png = { 0 };

  if (raw_format)
    return write_atomic_ex (image, path, NULL, buffer, raw_format, NULL, FALSE, FALSE, error);

  png.format = "png";
  png.bit_depth = bit_depth;
  png.width = gegl_buffer_get_width (buffer);
  png.height = gegl_buffer_get_height (buffer);
  return write_atomic (image, path, &png, buffer, FALSE, error);
}

GeglBuffer *
gimp_next_load_patch_png (const gchar         *path,
                          const GeglRectangle *bounds,
                          GError             **error)
{
  g_autoptr (GFile) file = g_file_new_for_path (path);

  if (! gegl_has_operation ("gegl:png-load"))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Missing PNG decoder");
      return NULL;
    }
  if (! valid_png (file, bounds))
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_INVALID_ARGUMENT,
                           "Expected a valid PNG file at the requested dimensions");
      return NULL;
    }
  return decode_raster (file, "gegl:png-load", bounds, NULL, error);
}

GimpLayer *
gimp_next_insert_candidate (GimpImage           *image,
                            GimpLayer           *source,
                            const GeglRectangle *bounds,
                            const gchar         *name,
                            GeglBuffer          *candidate,
                            GeglBuffer          *mask_pixels,
                            GError             **error)
{
  g_autoptr (GeglBuffer) coverage = NULL;
  GimpLayer             *parent = source ? gimp_layer_get_parent (source) : NULL;
  gint                   index = source ? gimp_item_get_index (GIMP_ITEM (source)) : 0;
  GimpLayer             *layer;
  GimpLayerMask         *mask;

  /* Reverse capture's byte-preserving mapping before converting to the
   * document's mask precision.
   */
  coverage = gegl_buffer_new (gegl_buffer_get_extent (mask_pixels), babl_format ("Y' u8"));
  gegl_buffer_copy (mask_pixels, NULL, GEGL_ABYSS_NONE, coverage, NULL);
  gegl_buffer_set_format (coverage, babl_format ("Y u8"));

  gimp_image_undo_group_start (image, GIMP_UNDO_GROUP_LAYER_ADD, "Insert repaired area");
  layer = gimp_layer_new (image, bounds->width, bounds->height,
                          gimp_image_get_layer_format (image, TRUE), name, 1.0,
                          gimp_image_get_default_new_layer_mode (image));
  if (layer)
    {
      gegl_buffer_copy (candidate, NULL, GEGL_ABYSS_NONE,
                        gimp_drawable_get_buffer (GIMP_DRAWABLE (layer)), NULL);
      if (! gimp_image_add_layer (image, layer, parent, index, TRUE))
        g_clear_object (&layer);
    }
  if (! layer)
    {
      gimp_image_undo_group_end (image);
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Cannot add repair layer");
      return NULL;
    }
  gimp_item_translate (GIMP_ITEM (layer), bounds->x, bounds->y, TRUE);
  mask = gimp_layer_create_mask (layer, GIMP_ADD_MASK_BLACK, NULL);
  if (mask)
    gegl_buffer_copy (coverage, NULL, GEGL_ABYSS_NONE,
                      gimp_drawable_get_buffer (GIMP_DRAWABLE (mask)), NULL);
  if (! mask || ! gimp_layer_add_mask (layer, mask, FALSE, TRUE, error))
    {
      g_clear_object (&mask);
      gimp_image_undo_group_end (image);
      gimp_image_undo (image);
      return NULL;
    }
  gimp_image_undo_group_end (image);
  return layer;
}

gboolean
gimp_next_export_recipe (GimpImage           *image,
                         GimpLayer           *layer,
                         const GeglRectangle *bounds,
                         gboolean             trim,
                         GeglSamplerType      sampler,
                         GimpNextOutput      *outputs,
                         guint                count,
                         GError             **error)
{
  g_autoptr (GHashTable) seen = g_hash_table_new_full (g_str_hash, g_str_equal, g_free, NULL);
  g_autoptr (GeglBuffer) source = NULL;
  guint                  i;

  for (i = 0; i < count; i++)
    if (! recipe_destination (image, outputs[i].dest_path, seen, error))
      return FALSE;
  source = render_region (image, layer, *bounds, 32);
  if (! source)
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED, "Cannot isolate layer");
      return FALSE;
    }
  if (trim)
    {
      GeglBuffer *cropped = trim_pixels (source);

      g_object_unref (source);
      source = cropped;
    }
  for (i = 0; i < count; i++)
    {
      GimpNextOutput *out = outputs + i;

      out->width = MAX (1, (gint) llround (gegl_buffer_get_width (source) * out->scale));
      out->height = MAX (1, (gint) llround (gegl_buffer_get_height (source) * out->scale));
      if (! encoder (out, error))
        return FALSE;
    }
  for (i = 0; i < count; i++)
    {
      g_autoptr (GeglBuffer) pixels = scale_pixels (source, &outputs[i], sampler);

      if (! write_atomic (image, outputs[i].dest_path, &outputs[i], pixels, FALSE, error))
        return FALSE;
    }
  return TRUE;
}

void
gimp_next_projection_read_pixels (GimpImage           *image,
                                  const GeglRectangle *rect,
                                  gdouble              scale,
                                  const Babl          *format,
                                  guchar              *out_buf,
                                  gint                 out_stride)
{
  GimpPickable *projection = GIMP_PICKABLE (gimp_image_get_projection (image));

  /* Render at full precision before downsampling. Evaluating operations at
   * mip levels can reuse partially invalidated tiles after zooms or edits.
   * Use the same output grid for a whole viewport and a sub-rectangle:
   * GEGL's rounding depends on the requested region. Smaller blocks at
   * very low zoom also bound the size of intermediate native buffers.
   */
  if (scale < 1.0)
    {
      GimpProjectable *projectable = GIMP_PROJECTABLE (image);
      GeglNode        *graph = gimp_projectable_get_graph (projectable);
      gint             bpp = babl_format_get_bytes_per_pixel (format);
      gint             tile = scale < 0.125 ? 128 : 256;
      /* A fractional resampling footprint can cross into the next block.
       * Give GEGL a trailing margin so the first read of an invalidated
       * filter has the same edge pixels as a warm read. Even at half
       * scale an odd-sized image ends in a fractional output pixel. */
      gdouble          scaled_w = gimp_image_get_width (image) * scale;
      gdouble          scaled_h = gimp_image_get_height (image) * scale;
      gint             width = ceil (scaled_w);
      gint             height = ceil (scaled_h);
      gboolean         aligned = (scale == 0.5 || scale == 0.25 ||
                                  scale == 0.125 || scale == 0.0625) &&
                                 scaled_w == width && scaled_h == height;
      gint             pitch = tile + (aligned ? 0 : 8);
      g_autofree guchar *scratch = NULL;
      gint             x, y;

      gimp_projectable_begin_render (projectable);
      for (y = (rect->y / tile) * tile; y < rect->y + rect->height; y += tile)
        for (x = (rect->x / tile) * tile; x < rect->x + rect->width; x += tile)
          {
            GeglRectangle block = { x, y, MIN (width - x, tile), MIN (height - y, tile) };
            GeglRectangle part;
            guchar       *dest;

            if (! gegl_rectangle_intersect (&part, &block, rect))
              continue;
            block.width = MIN (width - x, pitch);
            block.height = MIN (height - y, pitch);
            dest = out_buf + (gsize) (part.y - rect->y) * out_stride + (part.x - rect->x) * bpp;
            if (gegl_rectangle_equal (&part, &block))
              gegl_node_blit (graph, scale, &block, format, dest, out_stride, GEGL_BLIT_DEFAULT);
            else
              {
                gint row;

                if (! scratch)
                  scratch = g_malloc (pitch * pitch * bpp);
                gegl_node_blit (graph, scale, &block, format, scratch, pitch * bpp, GEGL_BLIT_DEFAULT);
                for (row = 0; row < part.height; row++)
                  memcpy (dest + (gsize) row * out_stride,
                          scratch + ((part.y - y + row) * pitch + part.x - x) * bpp, part.width * bpp);
              }
          }
      gimp_projectable_end_render (projectable);
      return;
    }

  gimp_image_flush (image);
  gimp_pickable_flush (projection);
  {
    GeglBuffer *buffer = gimp_pickable_get_buffer (projection);

    /* GEGL's single-pixel fast path can reuse a stale projection tile after
     * painting. Use a normal region read and return only the requested pixel.
     */
    if (rect && rect->width == 1 && rect->height == 1)
      {
        GeglRectangle pair = { rect->x, rect->y, 2, 1 };
        gint          bpp = babl_format_get_bytes_per_pixel (format);
        g_autofree guchar *pixels = g_malloc (bpp * 2);

        gegl_buffer_get (buffer, &pair, scale, format, pixels, bpp * 2, GEGL_ABYSS_NONE);
        memcpy (out_buf, pixels, bpp);
      }
    else
      gegl_buffer_get (buffer, rect, scale, format, out_buf, out_stride, GEGL_ABYSS_NONE);
  }
}

void
gimp_next_projection_read_rgba8_scaled (GimpImage           *image,
                                        const GeglRectangle *rect,
                                        gdouble              scale,
                                        guchar              *out_buf,
                                        gint                 out_stride)
{
  const Babl         *dst_format = babl_format ("R'G'B'A u8");
  const Babl         *work_format = color_input_format (image);
  GimpColorTransform *transform = get_display_srgb_transform (image, work_format, dst_format, TRUE);

  if (transform && rect && rect->width > 0 && rect->height > 0)
    {
      gint               work_stride = rect->width * babl_format_get_bytes_per_pixel (work_format);
      g_autofree guchar *work_buf = g_malloc ((gsize) work_stride * rect->height);
      gint               y;

      /* Keep the working space intact until the explicit ICC transform,
       * just as in the full-precision sampler.
       */
      const Babl *format = babl_format_with_space (babl_format_get_encoding (work_format),
                                                   gimp_image_get_layer_format (image, TRUE));
      gimp_next_projection_read_pixels (image, rect, scale, format, work_buf, work_stride);
      for (y = 0; y < rect->height; y++)
        gimp_color_transform_process_pixels (transform,
                                             work_format,
                                             work_buf + (gsize) y * work_stride,
                                             dst_format,
                                             out_buf + (gsize) y * out_stride,
                                             (gsize) rect->width);
    }
  else
    gimp_next_projection_read_pixels (image, rect, scale, dst_format, out_buf, out_stride);
}

gboolean
gimp_next_export_merged_rgba8 (GimpNextSession      *session,
                               GimpImage            *image,
                               const GeglRectangle  *rect,
                               guchar               *out_buf,
                               gint                  out_stride,
                               GError              **error)
{
  GimpImage *dup;
  GList     *layers;
  GimpLayer *merged;

  dup = gimp_image_duplicate (image);
  if (! dup)
    {
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                           "Failed to duplicate image for merged export");
      return FALSE;
    }

  layers = gimp_image_merge_visible_layers (dup,
                                            gimp_get_user_context (session->gimp),
                                            GIMP_CLIP_TO_IMAGE,
                                            FALSE, FALSE, NULL);
  if (! layers || ! GIMP_IS_LAYER (layers->data))
    {
      g_object_unref (dup);
      g_set_error_literal (error, GIMP_NEXT_ERROR, GIMP_NEXT_ERROR_FAILED,
                           "Merged export produced no layer");
      return FALSE;
    }

  merged = GIMP_LAYER (layers->data);
  gegl_buffer_get (gimp_drawable_get_buffer (GIMP_DRAWABLE (merged)),
                   rect, 1.0, babl_format ("R'G'B'A u8"),
                   out_buf, out_stride, GEGL_ABYSS_NONE);
  g_object_unref (dup);
  return TRUE;
}

static void
record_damage (GimpProjection *projection,
               gboolean        now,
               gint            x,
               gint            y,
               gint            width,
               gint            height,
               GArray         *damage)
{
  GimpNextDamage entry = { now, { x, y, width, height } };

  g_array_append_val (damage, entry);
}

GArray *
gimp_next_damage_start (GimpImage *image)
{
  GArray *damage = g_array_new (FALSE, FALSE, sizeof (GimpNextDamage));

  g_signal_connect (gimp_image_get_projection (image), "update",
                    G_CALLBACK (record_damage), damage);
  return damage;
}

void
gimp_next_damage_stop (GimpImage *image,
                       GArray    *damage)
{
  g_signal_handlers_disconnect_by_func (gimp_image_get_projection (image),
                                        record_damage, damage);
}
