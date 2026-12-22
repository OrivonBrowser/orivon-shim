/*
 * The cipher engine's surface: OpenSSL's EVP cipher calls, over a provider of this module's own that holds the
 * ciphers of OpenSSL's default provider and nothing else, so no digest, key or TLS code is linked but what a cipher
 * uses. crypto-engine/engine.ts is the only caller.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <openssl/core_dispatch.h>
#include <openssl/core_names.h>
#include <openssl/crypto.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/provider.h>
#include <openssl/rand.h>
#include "prov/implementations.h"
#include "prov/names.h"
#include "prov/providercommon.h"
#include "prov/provider_ctx.h"

#define EXPORT(name) __attribute__((export_name(#name))) name
#define ALG(names, functions) { names, "provider=orivon", functions }

static const OSSL_ALGORITHM ciphers[] = {
#define AES(bits) \
    ALG(PROV_NAMES_AES_##bits##_ECB, ossl_aes##bits##ecb_functions), \
    ALG(PROV_NAMES_AES_##bits##_CBC, ossl_aes##bits##cbc_functions), \
    ALG(PROV_NAMES_AES_##bits##_OFB, ossl_aes##bits##ofb_functions), \
    ALG(PROV_NAMES_AES_##bits##_CFB, ossl_aes##bits##cfb_functions), \
    ALG(PROV_NAMES_AES_##bits##_CFB1, ossl_aes##bits##cfb1_functions), \
    ALG(PROV_NAMES_AES_##bits##_CFB8, ossl_aes##bits##cfb8_functions), \
    ALG(PROV_NAMES_AES_##bits##_CTR, ossl_aes##bits##ctr_functions), \
    ALG(PROV_NAMES_AES_##bits##_OCB, ossl_aes##bits##ocb_functions), \
    ALG(PROV_NAMES_AES_##bits##_GCM, ossl_aes##bits##gcm_functions), \
    ALG(PROV_NAMES_AES_##bits##_CCM, ossl_aes##bits##ccm_functions), \
    ALG(PROV_NAMES_AES_##bits##_WRAP, ossl_aes##bits##wrap_functions), \
    ALG(PROV_NAMES_AES_##bits##_WRAP_PAD, ossl_aes##bits##wrappad_functions)
    AES(128), AES(192), AES(256),
    ALG(PROV_NAMES_AES_128_XTS, ossl_aes128xts_functions),
    ALG(PROV_NAMES_AES_256_XTS, ossl_aes256xts_functions),
#define ARIA(bits) \
    ALG(PROV_NAMES_ARIA_##bits##_GCM, ossl_aria##bits##gcm_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_CCM, ossl_aria##bits##ccm_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_ECB, ossl_aria##bits##ecb_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_CBC, ossl_aria##bits##cbc_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_OFB, ossl_aria##bits##ofb_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_CFB, ossl_aria##bits##cfb_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_CFB1, ossl_aria##bits##cfb1_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_CFB8, ossl_aria##bits##cfb8_functions), \
    ALG(PROV_NAMES_ARIA_##bits##_CTR, ossl_aria##bits##ctr_functions)
    ARIA(128), ARIA(192), ARIA(256),
#define CAMELLIA(bits) \
    ALG(PROV_NAMES_CAMELLIA_##bits##_ECB, ossl_camellia##bits##ecb_functions), \
    ALG(PROV_NAMES_CAMELLIA_##bits##_CBC, ossl_camellia##bits##cbc_functions), \
    ALG(PROV_NAMES_CAMELLIA_##bits##_OFB, ossl_camellia##bits##ofb_functions), \
    ALG(PROV_NAMES_CAMELLIA_##bits##_CFB, ossl_camellia##bits##cfb_functions), \
    ALG(PROV_NAMES_CAMELLIA_##bits##_CFB1, ossl_camellia##bits##cfb1_functions), \
    ALG(PROV_NAMES_CAMELLIA_##bits##_CFB8, ossl_camellia##bits##cfb8_functions), \
    ALG(PROV_NAMES_CAMELLIA_##bits##_CTR, ossl_camellia##bits##ctr_functions)
    CAMELLIA(128), CAMELLIA(192), CAMELLIA(256),
    ALG(PROV_NAMES_DES_EDE3_ECB, ossl_tdes_ede3_ecb_functions),
    ALG(PROV_NAMES_DES_EDE3_CBC, ossl_tdes_ede3_cbc_functions),
    ALG(PROV_NAMES_DES_EDE3_OFB, ossl_tdes_ede3_ofb_functions),
    ALG(PROV_NAMES_DES_EDE3_CFB, ossl_tdes_ede3_cfb_functions),
    ALG(PROV_NAMES_DES_EDE3_CFB8, ossl_tdes_ede3_cfb8_functions),
    ALG(PROV_NAMES_DES_EDE3_CFB1, ossl_tdes_ede3_cfb1_functions),
    ALG(PROV_NAMES_DES3_WRAP, ossl_tdes_wrap_cbc_functions),
    ALG(PROV_NAMES_DES_EDE_ECB, ossl_tdes_ede2_ecb_functions),
    ALG(PROV_NAMES_DES_EDE_CBC, ossl_tdes_ede2_cbc_functions),
    ALG(PROV_NAMES_DES_EDE_OFB, ossl_tdes_ede2_ofb_functions),
    ALG(PROV_NAMES_DES_EDE_CFB, ossl_tdes_ede2_cfb_functions),
    ALG(PROV_NAMES_SM4_ECB, ossl_sm4128ecb_functions),
    ALG(PROV_NAMES_SM4_CBC, ossl_sm4128cbc_functions),
    ALG(PROV_NAMES_SM4_CTR, ossl_sm4128ctr_functions),
    ALG(PROV_NAMES_SM4_OFB, ossl_sm4128ofb128_functions),
    ALG(PROV_NAMES_SM4_CFB, ossl_sm4128cfb128_functions),
    ALG(PROV_NAMES_ChaCha20, ossl_chacha20_functions),
    ALG(PROV_NAMES_ChaCha20_Poly1305, ossl_chacha20_ossl_poly1305_functions),
    { NULL, NULL, NULL }
};

static const OSSL_ALGORITHM *query (void *provctx, int operation, int *no_cache)
{
    *no_cache = 0;
    return operation == OSSL_OP_CIPHER ? ciphers : NULL;
}

static const OSSL_DISPATCH provider_functions[] = {
    { OSSL_FUNC_PROVIDER_QUERY_OPERATION, (void (*)(void))query },
    OSSL_DISPATCH_END
};

static int provider_init (const OSSL_CORE_HANDLE *handle, const OSSL_DISPATCH *in, const OSSL_DISPATCH **out, void **provctx)
{
    OSSL_FUNC_core_get_libctx_fn *get_libctx = NULL;
    for (; in->function_id != 0; in++)
        if (in->function_id == OSSL_FUNC_CORE_GET_LIBCTX)
            get_libctx = OSSL_FUNC_core_get_libctx(in);
    if (get_libctx == NULL || (*provctx = ossl_prov_ctx_new()) == NULL)
        return 0;
    ossl_prov_ctx_set0_libctx(*provctx, (OSSL_LIB_CTX *)get_libctx(handle));
    *out = provider_functions;
    return 1;
}

/* The one random number a cipher asks for is the key wrap of triple DES's: the host's own generator gives it. */
static int host_bytes (unsigned char *out, int length)
{
    while (length > 0) {
        int step = length > 256 ? 256 : length;
        if (getentropy(out, step) != 0)
            return 0;
        out += step;
        length -= step;
    }
    return 1;
}

static int host_status (void) { return 1; }

static RAND_METHOD host_random = { NULL, host_bytes, NULL, NULL, host_bytes, host_status };

static OSSL_LIB_CTX *library;

static int ready (void)
{
    if (library != NULL)
        return 1;
    OPENSSL_init_crypto(OPENSSL_INIT_LOAD_CRYPTO_STRINGS, NULL);
    RAND_set_rand_method(&host_random);
    library = OSSL_LIB_CTX_new();
    if (library == NULL || !OSSL_PROVIDER_add_builtin(library, "orivon", provider_init)
        || OSSL_PROVIDER_load(library, "orivon") == NULL)
        return 0;
    return 1;
}

uint8_t *EXPORT(orv_malloc) (int length) { return malloc(length > 0 ? length : 1); }

/* What passes through is a key or the person's data, so it is wiped before its room is given back. */
void EXPORT(orv_release) (uint8_t *pointer, int length)
{
    if (pointer != NULL)
        OPENSSL_cleanse(pointer, length);
    free(pointer);
}

EVP_CIPHER_CTX *EXPORT(orv_new) (const char *name, int encrypt, int wrap)
{
    EVP_CIPHER *cipher;
    EVP_CIPHER_CTX *context;
    if (!ready() || (cipher = EVP_CIPHER_fetch(library, name, NULL)) == NULL)
        return NULL;
    context = EVP_CIPHER_CTX_new();
    if (context != NULL && wrap)
        EVP_CIPHER_CTX_set_flags(context, EVP_CIPHER_CTX_FLAG_WRAP_ALLOW);
    if (context != NULL && EVP_CipherInit_ex(context, cipher, NULL, NULL, NULL, encrypt) != 1) {
        EVP_CIPHER_CTX_free(context);
        context = NULL;
    }
    /* The context holds a reference of its own. */
    EVP_CIPHER_free(cipher);
    return context;
}

void EXPORT(orv_free) (EVP_CIPHER_CTX *context) { EVP_CIPHER_CTX_free(context); }

int EXPORT(orv_iv_length) (EVP_CIPHER_CTX *context, int length)
{
    return EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_AEAD_SET_IVLEN, length, NULL) == 1;
}

int EXPORT(orv_key_length) (EVP_CIPHER_CTX *context, int length) { return EVP_CIPHER_CTX_set_key_length(context, length) == 1; }

int EXPORT(orv_key) (EVP_CIPHER_CTX *context, const uint8_t *key, const uint8_t *iv)
{
    return EVP_CipherInit_ex(context, NULL, NULL, key, iv, -1) == 1;
}

int EXPORT(orv_update) (EVP_CIPHER_CTX *context, uint8_t *out, int *out_length, const uint8_t *in, int length)
{
    return EVP_CipherUpdate(context, out, out_length, in, length);
}

int EXPORT(orv_final) (EVP_CIPHER_CTX *context, uint8_t *out, int *out_length) { return EVP_CipherFinal_ex(context, out, out_length); }

int EXPORT(orv_tag_get) (EVP_CIPHER_CTX *context, uint8_t *tag, int length)
{
    return EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_AEAD_GET_TAG, length, tag) == 1;
}

/* With no bytes, the length of the tag the cipher is to make or check. */
int EXPORT(orv_tag_set) (EVP_CIPHER_CTX *context, uint8_t *tag, int length)
{
    return EVP_CIPHER_CTX_ctrl(context, EVP_CTRL_AEAD_SET_TAG, length, tag) == 1;
}

void EXPORT(orv_padding) (EVP_CIPHER_CTX *context, int padding) { EVP_CIPHER_CTX_set_padding(context, padding); }

/*
 * The errors the library has queued, as `code\nlibrary\nreason\n` for each, oldest first, written into `text` and the
 * queue emptied. Returns the length written.
 */
int EXPORT(orv_errors) (char *text, int room)
{
    int used = 0;
    unsigned long code;
    while ((code = ERR_get_error()) != 0) {
        const char *lib = ERR_lib_error_string(code), *reason = ERR_reason_error_string(code);
        int written = snprintf(text + used, room - used, "%lu\n%s\n%s\n", code, lib != NULL ? lib : "", reason != NULL ? reason : "");
        if (written > 0 && written < room - used)
            used += written;
    }
    return used;
}
