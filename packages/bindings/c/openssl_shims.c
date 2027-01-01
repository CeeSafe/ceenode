/* SPDX-License-Identifier: MIT */
#include <openssl/asn1.h>
#include <openssl/bio.h>
#include <openssl/bn.h>
#include <openssl/crypto.h>
#include <openssl/ec.h>
#include <openssl/err.h>
#include <openssl/evp.h>
#include <openssl/pem.h>
#include <openssl/ssl.h>
#include <openssl/x509.h>
#include <stdint.h>

int64_t ceenode_SSL_ctrl(SSL *ssl, int32_t cmd, int64_t larg, void *parg) {
    return (int64_t)SSL_ctrl(ssl, cmd, (long)larg, parg);
}

int64_t ceenode_SSL_CTX_ctrl(SSL_CTX *ctx, int32_t cmd, int64_t larg, void *parg) {
    return (int64_t)SSL_CTX_ctrl(ctx, cmd, (long)larg, parg);
}

int64_t ceenode_SSL_CTX_callback_ctrl(SSL_CTX *ctx, int32_t cmd, void (*cb)(void)) {
    return (int64_t)SSL_CTX_callback_ctrl(ctx, cmd, cb);
}

SSL_SESSION *ceenode_d2i_SSL_SESSION(SSL_SESSION **a, const uint8_t **pp, int64_t length) {
    return d2i_SSL_SESSION(a, pp, (long)length);
}

int64_t ceenode_SSL_get_verify_result(const SSL *ssl) {
    return (int64_t)SSL_get_verify_result(ssl);
}

int32_t ceenode_BIO_meth_set_ctrl(BIO_METHOD *biom, void *ctrl) {
    return BIO_meth_set_ctrl(biom, (long (*)(BIO *, int, long, void *))ctrl);
}

uint64_t ceenode_ERR_get_error(void) {
    return (uint64_t)ERR_get_error();
}

uint64_t ceenode_ERR_peek_error(void) {
    return (uint64_t)ERR_peek_error();
}

void ceenode_ERR_error_string_n(uint64_t e, char *buf, size_t len) {
    ERR_error_string_n((unsigned long)e, buf, len);
}

const char *ceenode_ERR_lib_error_string(uint64_t e) {
    return ERR_lib_error_string((unsigned long)e);
}

const char *ceenode_ERR_reason_error_string(uint64_t e) {
    return ERR_reason_error_string((unsigned long)e);
}

const char *ceenode_X509_verify_cert_error_string(int64_t code) {
    return X509_verify_cert_error_string((long)code);
}

int64_t ceenode_SSL_CTX_set_timeout(SSL_CTX *ctx, int64_t seconds) {
    return (int64_t)SSL_CTX_set_timeout(ctx, (long)seconds);
}

int32_t ceenode_CRYPTO_get_ex_new_index(
    int32_t class_index,
    int64_t argl,
    void *argp,
    void *new_func,
    void *dup_func,
    void *free_func
) {
    return CRYPTO_get_ex_new_index(
        class_index,
        (long)argl,
        argp,
        (CRYPTO_EX_new *)new_func,
        (CRYPTO_EX_dup *)dup_func,
        (CRYPTO_EX_free *)free_func
    );
}

int32_t ceenode_X509_STORE_set_flags(X509_STORE *store, uint64_t flags) {
    return X509_STORE_set_flags(store, (unsigned long)flags);
}

uint64_t ceenode_EVP_MD_get_flags(const EVP_MD *md) {
    return (uint64_t)EVP_MD_get_flags(md);
}

uint64_t ceenode_ERR_peek_last_error(void) {
    return (uint64_t)ERR_peek_last_error();
}

int64_t ceenode_BIO_ctrl(BIO *bio, int32_t cmd, int64_t larg, void *parg) {
    return (int64_t)BIO_ctrl(bio, cmd, (long)larg, parg);
}

int32_t ceenode_PEM_bytes_read_bio(
    unsigned char **pdata,
    int64_t *plen,
    char **pnm,
    const char *name,
    BIO *bp,
    pem_password_cb *cb,
    void *u
) {
    long len = 0;
    int32_t r = PEM_bytes_read_bio(pdata, &len, pnm, name, bp, cb, u);
    if (plen != NULL) *plen = (int64_t)len;
    return r;
}

EVP_PKEY *ceenode_d2i_PUBKEY(EVP_PKEY **a, const unsigned char **pp, int64_t length) {
    return d2i_PUBKEY(a, pp, (long)length);
}

EVP_PKEY *ceenode_d2i_PublicKey(int32_t type, EVP_PKEY **a, const unsigned char **pp, int64_t length) {
    return d2i_PublicKey(type, a, pp, (long)length);
}

X509 *ceenode_d2i_X509(X509 **a, const unsigned char **pp, int64_t length) {
    return d2i_X509(a, pp, (long)length);
}

int32_t ceenode_BN_set_word(BIGNUM *a, uint64_t w) {
    return BN_set_word(a, (BN_ULONG)w);
}

ECDSA_SIG *ceenode_d2i_ECDSA_SIG(ECDSA_SIG **sig, const unsigned char **pp, int64_t len) {
    return d2i_ECDSA_SIG(sig, pp, (long)len);
}

int32_t ceenode_X509_NAME_print_ex(BIO *out, const X509_NAME *nm, int32_t indent, uint64_t flags) {
    return X509_NAME_print_ex(out, nm, indent, (unsigned long)flags);
}

ASN1_TIME *ceenode_ASN1_TIME_set(ASN1_TIME *s, int64_t t) {
    return ASN1_TIME_set(s, (time_t)t);
}

uint64_t ceenode_BN_get_word(const BIGNUM *a) {
    return (uint64_t)BN_get_word(a);
}
