/* SPDX-License-Identifier: GPL-3.0-or-later */
#pragma once

#include <gio/gio.h>
#include <gegl.h>
#include "libgimpbase/gimpbase.h"
#include "core/core-types.h"

G_BEGIN_DECLS

typedef struct _GimpNextSession GimpNextSession;
typedef struct _GimpNextOpacity GimpNextOpacity;
typedef struct _GimpNextPaint   GimpNextPaint;

typedef enum
{
  GIMP_NEXT_BRUSH,
  GIMP_NEXT_PENCIL,
  GIMP_NEXT_ERASER,
  GIMP_NEXT_CLONE,
  GIMP_NEXT_HEAL,
  GIMP_NEXT_DODGE,
  GIMP_NEXT_BURN,
  GIMP_NEXT_SMUDGE
} GimpNextPaintTool;

typedef struct
{
  gboolean      now;
  GeglRectangle rect;
} GimpNextDamage;

#define GIMP_NEXT_ERROR (gimp_next_error_quark ())

typedef enum
{
  GIMP_NEXT_ERROR_TARGET_LOCKED,
  GIMP_NEXT_ERROR_INVALID_ARGUMENT,
  GIMP_NEXT_ERROR_FAILED,
  GIMP_NEXT_ERROR_SOURCE
} GimpNextError;

GQuark gimp_next_error_quark (void);

#define NC_FILL_META "nc-fill-layer-v1"
gboolean gimp_next_mask_locked   (GimpLayer *layer);
gboolean gimp_next_target_locked (GimpItem  *item);

/* One session per worker process. Use the owning thread for every call.
 * Close images and finish transactions before shutting the session down.
 */
GimpNextSession * gimp_next_session_new               (const gchar      *temp_gimpdir,
                                                       GError          **error);
void              gimp_next_session_free              (GimpNextSession  *session);
Gimp            * gimp_next_session_get_gimp          (GimpNextSession  *session);
gint              gimp_next_session_get_image_count   (GimpNextSession  *session);
void              gimp_next_session_clear_warnings    (GimpNextSession  *session);
guint             gimp_next_session_get_warning_count (GimpNextSession  *session);
const gchar     * gimp_next_session_get_warning       (GimpNextSession  *session,
                                                       guint             index);

/* Caller owns the opened or created image. Layer lookup returns a borrowed reference. */
GimpImage * gimp_next_create_image       (GimpNextSession  *session,
                                          gint              width,
                                          gint              height,
                                          GimpPrecision     precision,
                                          gdouble           resolution_x,
                                          gdouble           resolution_y,
                                          const gchar      *background);
GimpImage * gimp_next_open_xcf           (GimpNextSession  *session,
                                          const gchar      *path,
                                          GError          **error);
/* Temporarily disable grayscale inspection while sampling the artwork. */
typedef GList GimpNextMaskViews;
GimpNextMaskViews *gimp_next_hide_inspected_masks    (GimpImage *image);
void               gimp_next_restore_inspected_masks (GimpNextMaskViews *shown);
G_DEFINE_AUTOPTR_CLEANUP_FUNC (GimpNextMaskViews, gimp_next_restore_inspected_masks)

void        gimp_next_restore_mask_coverage (GimpDrawable   *mask);
void        gimp_next_restore_colormap     (GimpImage      *image,
                                            const guchar   *colors,
                                            gint            count);
const gchar * gimp_next_raster_format    (const gchar       *path);
GimpImage * gimp_next_import_image       (GimpNextSession  *session,
                                          const gchar      *path,
                                          GError          **error);

/* The recipe fills width, height and bytes after validating the complete batch. */
typedef struct
{
  const gchar *dest_path;
  const gchar *format;
  gint         quality;
  const gchar *matte_hex;
  gint         bit_depth;
  gdouble      scale;
  gint         width, height;
  goffset      bytes;
  gboolean     include_metadata;
} GimpNextOutput;

/* Check for aliases before opening the input, including for a dry run. */
gboolean    gimp_next_check_batch_dest   (GimpNextSession  *session,
                                          const gchar      *input_path,
                                          const gchar      *dest_path,
                                          GError          **error);
GimpImage * gimp_next_open_batch_input   (GimpNextSession  *session,
                                          const gchar      *input_path,
                                          GError          **error);
gboolean    gimp_next_resize_export      (GimpImage        *image,
                                          gint              max_long_edge,
                                          gboolean          dry_run,
                                          GimpNextOutput   *output,
                                          GError          **error);
gboolean    gimp_next_export_recipe      (GimpImage           *image,
                                          GimpLayer           *layer,
                                          const GeglRectangle *bounds,
                                          gboolean             trim,
                                          GeglSamplerType      sampler,
                                          GimpNextOutput      *outputs,
                                          guint                count,
                                          GError             **error);
gboolean    gimp_next_export_image       (GimpImage        *image,
                                          const gchar      *dest_path,
                                          const gchar      *format,
                                          gint              quality,
                                          const gchar      *matte_hex,
                                          gint              bit_depth,
                                          goffset          *bytes,
                                          GError          **error);
gboolean    gimp_next_export_image_ex    (GimpImage        *image,
                                          const gchar      *dest_path,
                                          const gchar      *format,
                                          gint              quality,
                                          const gchar      *matte_hex,
                                          gint              bit_depth,
                                          gboolean          allow_overwrite_source,
                                          gboolean          include_metadata,
                                          goffset          *bytes,
                                          GError          **error);
gboolean    gimp_next_estimate_export_size (GimpImage      *image,
                                            const gchar    *format,
                                            gint            quality,
                                            const gchar    *matte_hex,
                                            gint            bit_depth,
                                            goffset        *bytes,
                                            GError        **error);
gboolean    gimp_next_save_layer_pixels  (GimpImage        *image,
                                          GeglBuffer       *buffer,
                                          const gchar      *path,
                                          gint              bit_depth,
                                          const Babl       *raw_format,
                                          GError          **error);
gboolean    gimp_next_write_png8         (GimpImage        *image,
                                          const gchar      *path,
                                          GBytes           *encoded,
                                          GError          **error);
gboolean    gimp_next_save_xcf_copy      (GimpNextSession  *session,
                                          GimpImage        *image,
                                          const gchar      *dest_path,
                                          GError          **error);
gboolean    gimp_next_save_xcf           (GimpImage        *image,
                                          const gchar      *dest_path,
                                          gboolean          protected_open,
                                          GError          **error);
GimpLayer * gimp_next_find_layer_by_name (GimpImage        *image,
                                          const gchar      *name);
/* Returns a floating layer. Fill is transparent, white, black or #RRGGBB. */
GimpLayer * gimp_next_new_layer          (GimpImage        *image,
                                          const gchar      *name,
                                          const gchar      *fill);
void        gimp_next_push_duplicated_filters (GimpImage *image, GimpLayer *layer);
/* The duplicate is inserted above the original and owned by the image. */
GimpLayer * gimp_next_duplicate_layer    (GimpLayer        *original);

/* Capture returns an owned SHA-256 string. NULL layer means merged.
 * Load each PNG at the placement size before starting the edit. The caller
 * owns the buffers, and the image owns the inserted layer and mask.
 */
gchar     * gimp_next_capture_patch      (GimpImage           *image,
                                          GimpLayer           *layer,
                                          const GeglRectangle *bounds,
                                          const gchar         *crop_path,
                                          const gchar         *mask_path,
                                          GError             **error);
GeglBuffer * gimp_next_load_patch_png    (const gchar         *path,
                                          const GeglRectangle *bounds,
                                          GError             **error);
GimpLayer * gimp_next_insert_candidate   (GimpImage           *image,
                                          GimpLayer           *source,
                                          const GeglRectangle *bounds,
                                          const gchar         *name,
                                          GeglBuffer          *candidate,
                                          GeglBuffer          *mask_pixels,
                                          GError             **error);

/* Cancel and commit consume the gesture. Commit uses the last update. */
GimpNextOpacity * gimp_next_opacity_begin  (GimpLayer       *layer);
void              gimp_next_opacity_update (GimpNextOpacity *gesture,
                                            gdouble          opacity);
void              gimp_next_opacity_cancel (GimpNextOpacity *gesture);
void              gimp_next_opacity_commit (GimpNextOpacity *gesture);

typedef struct
{
  GimpDrawable *drawable;
  gint          x, y;
  gboolean      aligned;
  gboolean      sample_merged;
} GimpNextPaintSource;

typedef struct
{
  gdouble opacity;      /* 0.0..1.0; <= 0 defaults to 1.0 unless explicit_opacity */
  gboolean explicit_opacity;
  gint    dodge_range;  /* 0=shadows, 1=midtones, 2=highlights */
  gdouble exposure;     /* 1.0..100.0 (dodge/burn) */
  gdouble flow;
  gdouble load_length;
  guint   rgb_component_mask;  /* 0 keeps all active components */
  gdouble rate;         /* 0.0..100.0 (smudge) */
  /* Optional preset. The document retains the mask until all replicas finish. */
  GBytes   *mask;
  gint      texture_width, texture_height;
  gdouble   texture_repeat, texture_depth, texture_motion;
  gboolean  texture_fixed;
  gint      width, height;
  gdouble   spacing;  /* fraction of the tip diameter, 0 for a stock tool */
  gdouble   angle, roundness, scatter, size_jitter, opacity_jitter;
  gboolean  pressure_size;
  gboolean  tilt_angle, tilt_size;
  gdouble   size_min, size_mid, opacity_min, opacity_mid;
} GimpNextPaintExtra;

/* Coordinates are in image space. Cancel and commit consume the stroke. */
GimpNextPaint * gimp_next_paint_begin  (GimpNextSession   *session,
                                        GimpImage         *image,
                                        GimpDrawable      *drawable,
                                        gdouble            brush_size,
                                        gdouble            hardness,
                                        gboolean           pressure_to_opacity,
                                        const GimpCoords  *first_coords,
                                        GError           **error);
/* The original entry point uses #ff00ff. color_hex is an sRGB #RRGGBB. */
GimpNextPaint * gimp_next_paint_begin_with_color
                                       (GimpNextSession   *session,
                                        GimpImage         *image,
                                        GimpDrawable      *drawable,
                                        gdouble            brush_size,
                                        gdouble            hardness,
                                        gboolean           pressure_to_opacity,
                                        const gchar       *color_hex,
                                        const GimpCoords  *first_coords,
                                        GError           **error);
GimpNextPaint * gimp_next_paint_begin_tool
                                       (GimpNextSession   *session,
                                        GimpImage         *image,
                                        GimpDrawable      *drawable,
                                        GimpNextPaintTool  tool,
                                        gdouble            brush_size,
                                        gdouble            hardness,
                                        gboolean           pressure_to_opacity,
                                        const gchar       *color_hex,
                                        const GimpCoords  *first_coords,
                                        GError           **error);
GimpNextPaint * gimp_next_paint_begin_source
                                       (GimpNextSession         *session,
                                        GimpImage               *image,
                                        GimpDrawable            *drawable,
                                        GimpNextPaintTool        tool,
                                        const GimpNextPaintSource *source,
                                        gdouble                  brush_size,
                                        gdouble                  hardness,
                                        gboolean                 pressure_to_opacity,
                                        const gchar             *color_hex,
                                        const GimpCoords        *first_coords,
                                        GError                 **error);
GimpNextPaint * gimp_next_paint_begin_ex
                                       (GimpNextSession           *session,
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
                                        GError                   **error);
void            gimp_next_paint_append (GimpNextPaint     *tx,
                                        const GimpCoords  *coords,
                                        guint32            time_ms);
gboolean        gimp_next_same_pixels   (GeglBuffer *target, GeglBuffer *source, const GeglRectangle *area);
gboolean        gimp_next_paint_finish_dabs (GimpNextPaint *tx);
void            gimp_next_paint_cancel (GimpNextPaint     *tx);
void            gimp_next_paint_commit (GimpNextPaint     *tx);

/* Unref the returned filter after abort or commit. Revision borrows it. */
GimpDrawableFilter * gimp_next_filter_preview_begin  (GimpNextSession     *session,
                                                      GimpDrawable        *drawable,
                                                      const gchar         *op_name,
                                                      const gchar         *undo_desc,
                                                      const gchar * const *prop_names,
                                                      const gdouble       *prop_doubles,
                                                      guint                n_props,
                                                      GError             **error);
GimpDrawableFilter * gimp_next_filter_preview_config (GimpNextSession     *session,
                                                      GimpDrawable        *drawable,
                                                      const gchar         *op_name,
                                                      const gchar         *undo_desc,
                                                      GObject             *config,
                                                      GError             **error);
gboolean             gimp_next_filter_preview_update_doubles
                                                     (GimpDrawableFilter  *filter,
                                                      const gchar * const *prop_names,
                                                      const gdouble       *prop_doubles,
                                                      guint                n_props,
                                                      GError             **error);
void                 gimp_next_filter_preview_abort  (GimpDrawableFilter  *filter);
gboolean             gimp_next_filter_commit_live    (GimpDrawableFilter  *filter);
gboolean             gimp_next_filter_remove         (GimpDrawableFilter  *filter);
gboolean             gimp_next_filter_revise_doubles (GimpDrawableFilter  *filter,
                                                      const gchar * const *prop_names,
                                                      const gdouble       *prop_doubles,
                                                      guint                n_props,
                                                      GError             **error);

guint64  gimp_next_histogram             (GimpImage           *image,
                                          GimpLayer           *layer,
                                          gint                 bins,
                                          guint64              counts[4][256]);

/* Sample straight RGBA before display quantization. NULL layer means merged. */
#define GIMP_NEXT_MAX_SAMPLE_RADIUS 10
void     gimp_next_sample_color          (GimpImage           *image,
                                          GimpLayer           *layer,
                                          gint                 x,
                                          gint                 y,
                                          gint                 radius,
                                          gfloat               document[4],
                                          gfloat               srgb[4]);
void     gimp_next_projection_read_rgba8 (GimpImage           *image,
                                          const GeglRectangle *rect,
                                          guchar              *out_buf,
                                          gint                 out_stride);
/* rect is in scaled output pixels, as in gegl_buffer_get(). The caller
 * clips to ceil(image size * scale) and supplies a stride for the format.
 */
void     gimp_next_projection_read_pixels
                                         (GimpImage           *image,
                                          const GeglRectangle *rect,
                                          gdouble              scale,
                                          const Babl          *format,
                                          guchar              *out_buf,
                                          gint                 out_stride);
void     gimp_next_projection_read_rgba8_scaled
                                         (GimpImage           *image,
                                          const GeglRectangle *rect,
                                          gdouble              scale,
                                          guchar              *out_buf,
                                          gint                 out_stride);
gboolean gimp_next_export_merged_rgba8   (GimpNextSession     *session,
                                          GimpImage           *image,
                                          const GeglRectangle *rect,
                                          guchar              *out_buf,
                                          gint                 out_stride,
                                          GError             **error);

/* Stop recording before iterating over the GimpNextDamage array or
 * releasing it with g_array_unref(). Keep the image alive until then.
 */
GArray * gimp_next_damage_start          (GimpImage           *image);
void     gimp_next_damage_stop           (GimpImage           *image,
                                          GArray              *damage);

G_END_DECLS
