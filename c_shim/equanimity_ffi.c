#include <lean/lean.h>
#include <pthread.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

extern void lean_initialize_runtime_module(void);
extern void lean_initialize_thread(void);
extern lean_object* initialize_equanimity_EquanimityShell_Ffi(uint8_t builtin);

extern lean_object* equanimity_lean_schema_hash(void);
extern lean_object* equanimity_lean_step_battle(lean_object* states, lean_object* in_bytes);
extern lean_object* equanimity_lean_replay_battle(lean_object* in_bytes);
extern lean_object* equanimity_lean_init_world(void);
extern lean_object* equanimity_lean_step_world(lean_object* world_state, lean_object* in_bytes);

static pthread_once_t g_init_once = PTHREAD_ONCE_INIT;
static int32_t g_init_status = 0;
static pthread_mutex_t g_state_mu = PTHREAD_MUTEX_INITIALIZER;
static lean_object* g_state_table = NULL;
static pthread_mutex_t g_world_mu = PTHREAD_MUTEX_INITIALIZER;
static lean_object* g_world_state = NULL;

static void equanimity_init_once(void) {
    lean_initialize_runtime_module();
    lean_object* res = initialize_equanimity_EquanimityShell_Ffi(1 /* builtin */);
    if (lean_io_result_is_error(res)) {
        lean_io_result_show_error(res);
        lean_dec_ref(res);
        g_init_status = -1;
        return;
    }
    lean_dec_ref(res);
    lean_io_mark_end_initialization();
    g_state_table = lean_box(0); /* List.nil */

    lean_object* wres = equanimity_lean_init_world();
    if (lean_io_result_is_error(wres)) {
        lean_io_result_show_error(wres);
        lean_dec_ref(wres);
        g_init_status = -1;
        return;
    }
    lean_object* wval = lean_io_result_get_value(wres);
    lean_inc(wval);
    g_world_state = wval;
    lean_dec_ref(wres);

    g_init_status = 0;
}

static int32_t ensure_lean_ready(void) {
    static _Thread_local int tls_initialized = 0;
    pthread_once(&g_init_once, equanimity_init_once);
    if (g_init_status != 0) {
        return g_init_status;
    }
    if (!tls_initialized) {
        lean_initialize_thread();
        tls_initialized = 1;
    }
    return 0;
}

static lean_object* make_input_byte_array(const uint8_t* in_ptr, size_t in_len) {
    lean_object* ba = lean_alloc_sarray(1, in_len, in_len);
    if (in_len > 0) {
        memcpy(lean_sarray_cptr(ba), in_ptr, in_len);
    }
    return ba;
}

static int32_t copy_byte_array(
    b_lean_obj_res ba,
    uint8_t** out_ptr,
    size_t* out_len
) {
    size_t len = lean_sarray_size(ba);
    size_t alloc_len = (len == 0) ? 1 : len;
    uint8_t* buf = (uint8_t*)malloc(alloc_len);
    if (buf == NULL) {
        return -2;
    }
    if (len > 0) {
        memcpy(buf, lean_sarray_cptr(ba), len);
    }
    *out_ptr = buf;
    *out_len = len;
    return 0;
}

static int32_t copy_io_byte_array_result(
    lean_object* res,
    uint8_t** out_ptr,
    size_t* out_len
) {
    if (lean_io_result_is_error(res)) {
        lean_io_result_show_error(res);
        lean_dec_ref(res);
        return -3;
    }

    b_lean_obj_res ba = lean_io_result_get_value(res);
    int32_t rc = copy_byte_array(ba, out_ptr, out_len);
    lean_dec_ref(res);
    return rc;
}

int32_t equanimity_schema_hash(
    const uint8_t* in_ptr,
    size_t in_len,
    uint8_t** out_ptr,
    size_t* out_len
) {
    (void)in_ptr;
    (void)in_len;
    if (out_ptr == NULL || out_len == NULL) {
        return -1;
    }
    *out_ptr = NULL;
    *out_len = 0;

    int32_t init_rc = ensure_lean_ready();
    if (init_rc != 0) {
        return init_rc;
    }

    lean_object* res = equanimity_lean_schema_hash();
    return copy_io_byte_array_result(res, out_ptr, out_len);
}

int32_t equanimity_step_battle(
    const uint8_t* in_ptr,
    size_t in_len,
    uint8_t** out_ptr,
    size_t* out_len
) {
    if (out_ptr == NULL || out_len == NULL || (in_len > 0 && in_ptr == NULL)) {
        return -1;
    }
    *out_ptr = NULL;
    *out_len = 0;

    int32_t init_rc = ensure_lean_ready();
    if (init_rc != 0) {
        return init_rc;
    }

    lean_object* in_ba = make_input_byte_array(in_ptr, in_len);

    pthread_mutex_lock(&g_state_mu);
    lean_object* states = g_state_table;
    g_state_table = NULL;
    lean_object* res = equanimity_lean_step_battle(states, in_ba);
    if (lean_io_result_is_error(res)) {
        lean_io_result_show_error(res);
        lean_dec_ref(res);
        g_state_table = lean_box(0);
        pthread_mutex_unlock(&g_state_mu);
        return -3;
    }

    b_lean_obj_res pair = lean_io_result_get_value(res);
    lean_object* next_states = lean_ctor_get(pair, 0);
    lean_inc(next_states);
    g_state_table = next_states;
    b_lean_obj_res ba = lean_ctor_get(pair, 1);
    int32_t rc = copy_byte_array(ba, out_ptr, out_len);
    lean_dec_ref(res);
    pthread_mutex_unlock(&g_state_mu);
    return rc;
}

int32_t equanimity_replay_battle(
    const uint8_t* in_ptr,
    size_t in_len,
    uint8_t** out_ptr,
    size_t* out_len
) {
    if (out_ptr == NULL || out_len == NULL || (in_len > 0 && in_ptr == NULL)) {
        return -1;
    }
    *out_ptr = NULL;
    *out_len = 0;

    int32_t init_rc = ensure_lean_ready();
    if (init_rc != 0) {
        return init_rc;
    }

    lean_object* in_ba = make_input_byte_array(in_ptr, in_len);
    lean_object* res = equanimity_lean_replay_battle(in_ba);
    return copy_io_byte_array_result(res, out_ptr, out_len);
}

int32_t equanimity_step_world(
    const uint8_t* in_ptr,
    size_t in_len,
    uint8_t** out_ptr,
    size_t* out_len
) {
    if (out_ptr == NULL || out_len == NULL || (in_len > 0 && in_ptr == NULL)) {
        return -1;
    }
    *out_ptr = NULL;
    *out_len = 0;

    int32_t init_rc = ensure_lean_ready();
    if (init_rc != 0) {
        return init_rc;
    }

    lean_object* in_ba = make_input_byte_array(in_ptr, in_len);

    pthread_mutex_lock(&g_world_mu);
    lean_object* world_st = g_world_state;
    g_world_state = NULL;
    lean_object* res = equanimity_lean_step_world(world_st, in_ba);
    if (lean_io_result_is_error(res)) {
        lean_io_result_show_error(res);
        lean_dec_ref(res);
        lean_object* wres = equanimity_lean_init_world();
        if (!lean_io_result_is_error(wres)) {
            lean_object* wval = lean_io_result_get_value(wres);
            lean_inc(wval);
            g_world_state = wval;
        }
        lean_dec_ref(wres);
        pthread_mutex_unlock(&g_world_mu);
        return -3;
    }

    b_lean_obj_res pair = lean_io_result_get_value(res);
    lean_object* next_world = lean_ctor_get(pair, 0);
    lean_inc(next_world);
    g_world_state = next_world;
    b_lean_obj_res ba = lean_ctor_get(pair, 1);
    int32_t rc = copy_byte_array(ba, out_ptr, out_len);
    lean_dec_ref(res);
    pthread_mutex_unlock(&g_world_mu);
    return rc;
}

void equanimity_free_buf(uint8_t* ptr, size_t len) {
    (void)len;
    free(ptr);
}
