// The int16 product of an int8 weight matrix and an int16 vector (KEHOACH 3.14 step 2.5), as esp-dl 3.3.14's W8A16
// Gemm gives it: QACC from the bias, every product exact, rounded half up as tie728_s16_vector_round_result does.
//
// void ai_engine_gemv_w8a16_esp32s3(int16_t *y, const int16_t *x, const int8_t *w, const int32_t *run)
// run: blocks of 8 outputs, inputs (a multiple of 8), shift (1 or more), the bias in reset_bias_layout's int16 order
// (64 bytes a block), add (1 adds each output to y saturating). w: [blocks][inputs][8]. Pointers 16-byte aligned.

    .text
    .align  4
    .global ai_engine_gemv_w8a16_esp32s3
    .type   ai_engine_gemv_w8a16_esp32s3, @function

// a2 y, a3 x, a4 w, a6 blocks, a7 groups of 8 inputs, a8 shift - 1, a9 bias, a10 add, a11 the block's x, a12 1;
// q6 1 in every int16 lane, q7 zero.
ai_engine_gemv_w8a16_esp32s3:
    entry   a1, 32
    l32i    a6, a5, 0
    l32i    a7, a5, 4
    l32i    a8, a5, 8
    l32i    a9, a5, 12
    l32i    a10, a5, 16
    srli    a7, a7, 3
    addi    a8, a8, -1
    movi.n  a12, 1
    ee.movi.32.q    q6, a12, 0
    ee.movi.32.q    q6, a12, 1
    ee.movi.32.q    q6, a12, 2
    ee.movi.32.q    q6, a12, 3
    movi.n  a13, 16
    wsr.sar a13
    ee.vsl.32       q5, q6
    ee.orq          q6, q5, q6
    ee.zero.q       q7
    beqz    a6, 3f
0:
    ee.ld.qacc_l.l.128.ip   a9, 16
    ee.ld.qacc_l.h.32.ip    a9, 16
    ee.ld.qacc_h.l.128.ip   a9, 16
    ee.ld.qacc_h.h.32.ip    a9, 16
    mov     a11, a3
    loopgtz a7, 1f
    ee.vld.128.ip   q0, a11, 16
    ee.vld.128.ip   q1, a4, 16
    ee.vcmp.lt.s8   q2, q1, q7
    ee.vzip.8       q1, q2
    ee.vsmulas.s16.qacc     q1, q0, 0
    ee.vsmulas.s16.qacc     q2, q0, 1
    ee.vld.128.ip   q1, a4, 16
    ee.vcmp.lt.s8   q2, q1, q7
    ee.vzip.8       q1, q2
    ee.vsmulas.s16.qacc     q1, q0, 2
    ee.vsmulas.s16.qacc     q2, q0, 3
    ee.vld.128.ip   q1, a4, 16
    ee.vcmp.lt.s8   q2, q1, q7
    ee.vzip.8       q1, q2
    ee.vsmulas.s16.qacc     q1, q0, 4
    ee.vsmulas.s16.qacc     q2, q0, 5
    ee.vld.128.ip   q1, a4, 16
    ee.vcmp.lt.s8   q2, q1, q7
    ee.vzip.8       q1, q2
    ee.vsmulas.s16.qacc     q1, q0, 6
    ee.vsmulas.s16.qacc     q2, q0, 7
1:
    ee.srcmb.s16.qacc       q3, a8, 0
    ee.vsmulas.s16.qacc     q6, q6, 0
    ee.srcmb.s16.qacc       q3, a12, 0
    beqz    a10, 2f
    ee.vld.128.ip   q4, a2, 0
    ee.vadds.s16    q3, q3, q4
2:
    ee.vst.128.ip   q3, a2, 16
    addi    a6, a6, -1
    bnez    a6, 0b
3:
    retw.n
