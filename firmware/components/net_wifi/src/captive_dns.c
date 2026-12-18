#include "net_wifi/captive_dns.h"

#include <fcntl.h>
#include <string.h>
#include <unistd.h>

#include "esp_attr.h"
#include "esp_log.h"
#include "lwip/sockets.h"

#define DNS_PORT 53
#define PACKET_BYTES 512 // RFC 1035: DNS over UDP stays within 512 bytes
#define HEADER_BYTES 12
#define QUESTION_TAIL_BYTES 5 // the name's zero byte, type, class
#define ANSWER_BYTES 16       // name pointer, type, class, TTL, length, IPv4
#define TYPE_A 1
#define CLASS_IN 1
#define TTL_S 60
#define QR_RESPONSE 0x80
#define AA_AUTHORITATIVE 0x04
#define RD_RECURSION 0x01
#define OPCODE_MASK 0x78
#define LABEL_POINTER 0xC0
#define NAME_POINTER_HI 0xC0 // the question's name, right after the 12-byte header
#define NAME_POINTER_LO 0x0C

static const char *TAG = "captive_dns";

static int s_sock = -1;
static uint32_t s_ip;
static EXT_RAM_BSS_ATTR uint8_t s_packet[PACKET_BYTES];

bool net_wifi_captive_dns_open(uint32_t ip)
{
    if (s_sock >= 0) { return true; }
    const int sock = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (sock < 0) { return false; }
    const struct sockaddr_in addr = {
        .sin_family = AF_INET, .sin_port = htons(DNS_PORT), .sin_addr.s_addr = ip};
    const int flags = fcntl(sock, F_GETFL, 0);
    if (flags < 0 || fcntl(sock, F_SETFL, flags | O_NONBLOCK) != 0 ||
        bind(sock, (const struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(sock);
        return false;
    }
    s_sock = sock;
    s_ip = ip;
    ESP_LOGI(TAG, "every name answers with the board");
    return true;
}

// The end of the only question: labels up to a zero byte, then type and class; 0 when it runs past len.
static size_t question_end(const uint8_t *packet, size_t len)
{
    size_t at = HEADER_BYTES;
    while (at < len && packet[at] != 0) {
        if ((packet[at] & LABEL_POINTER) != 0) { return 0; }
        at += (size_t)packet[at] + 1;
    }
    at += QUESTION_TAIL_BYTES;
    return at <= len ? at : 0;
}

static size_t answer(uint8_t *packet, size_t len)
{
    if (len < HEADER_BYTES || (packet[2] & (QR_RESPONSE | OPCODE_MASK)) != 0) { return 0; }
    if (packet[4] != 0 || packet[5] != 1) { return 0; }
    const size_t end = question_end(packet, len);
    if (end == 0) { return 0; }
    const bool type_a = packet[end - 4] == 0 && packet[end - 3] == TYPE_A;
    packet[2] = QR_RESPONSE | AA_AUTHORITATIVE | (packet[2] & RD_RECURSION);
    packet[3] = 0;
    packet[6] = 0;
    packet[7] = type_a ? 1 : 0;
    memset(&packet[8], 0, 4);
    if (!type_a) { return end; }
    if (end + ANSWER_BYTES > PACKET_BYTES) { return 0; }
    const uint8_t record[ANSWER_BYTES - sizeof(s_ip)] = {
        NAME_POINTER_HI, NAME_POINTER_LO, 0, TYPE_A, 0, CLASS_IN, 0, 0, 0, TTL_S, 0, sizeof(s_ip)};
    memcpy(&packet[end], record, sizeof(record));
    memcpy(&packet[end + sizeof(record)], &s_ip, sizeof(s_ip));
    return end + ANSWER_BYTES;
}

void net_wifi_captive_dns_serve(void)
{
    while (s_sock >= 0) {
        struct sockaddr_in from;
        socklen_t from_len = sizeof(from);
        const int got = recvfrom(s_sock, s_packet, sizeof(s_packet), 0, (struct sockaddr *)&from, &from_len);
        if (got <= 0) { return; }
        const size_t reply = answer(s_packet, (size_t)got);
        if (reply > 0) { sendto(s_sock, s_packet, reply, 0, (const struct sockaddr *)&from, from_len); }
    }
}

void net_wifi_captive_dns_close(void)
{
    if (s_sock < 0) { return; }
    close(s_sock);
    s_sock = -1;
    ESP_LOGI(TAG, "closed");
}
