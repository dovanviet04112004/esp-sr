# GENERATED FILE - DO NOT EDIT.
# Source: contracts/schema/*.schema.json
# Regenerate: python3 tools/gen_contracts.py

from typing import Literal, NotRequired, TypedDict
AckKind = Literal['NAV', 'TRACK']


class Ack(TypedDict):
    boot: int
    captureSeq: NotRequired[int]
    kind: NotRequired[AckKind]
    fileSeq: NotRequired[int]



class ActivitySetLines(TypedDict):
    good: NotRequired[str]
    dark: NotRequired[str]
    bright: NotRequired[str]
    blurry: NotRequired[str]
    small: NotRequired[str]
    cut: NotRequired[str]
    skip: NotRequired[str]
    stopped: NotRequired[str]
    unfinished: NotRequired[str]
    shooting: NotRequired[str]
    skipped: NotRequired[str]
    skip_later: NotRequired[str]
    skip_never: NotRequired[str]
    updating: NotRequired[str]

ActivitySetActivitiesItemActionsItemKind = Literal['PHOTO', 'NOTE']


class ActivitySetActivitiesItemActionsItem(TypedDict):
    kind: ActivitySetActivitiesItemActionsItemKind
    names: list[int]
    checks: int
    skipAfter: NotRequired[int]
    askClip: NotRequired[str]
    missingClip: NotRequired[str]



class ActivitySetActivitiesItem(TypedDict):
    id: str
    text: str
    openClip: NotRequired[str]
    doneClip: NotRequired[str]
    actions: list[ActivitySetActivitiesItemActionsItem]



class ActivitySet(TypedDict):
    version: int
    names: list[str]
    lines: ActivitySetLines
    activities: list[ActivitySetActivitiesItem]



class BoardTicket(TypedDict):
    token: str
    expiresAt: int

CaptureMode = Literal['PHOTO', 'DETECT', 'JOURNAL', 'SAMPLE']


class Capture(TypedDict):
    deviceId: str
    boot: int
    captureSeq: int
    mode: CaptureMode
    uptimeMs: int
    sentBoot: int
    sentUptimeMs: int
    late: bool
    imageBytes: int
    sent: bool
    saved: bool
    noteMs: int
    noteBytes: int
    noteDropped: int
    noteSaved: bool
    utcMs: NotRequired[int]
    sampleId: NotRequired[str]



class ClaimAsk(TypedDict):
    deviceId: str

ClaimOfferState = Literal['OFFERED', 'OWNED']


class ClaimOffer(TypedDict):
    state: ClaimOfferState
    url: NotRequired[str]
    expiresInS: NotRequired[int]



class ClipAsk(TypedDict):
    deviceId: str
    clip: str
    index: int



class CommandSetCommandsItem(TypedDict):
    id: str
    text: str
    response: NotRequired[str]
    clip: NotRequired[str]



class CommandSet(TypedDict):
    version: int
    commands: list[CommandSetCommandsItem]



class DetectionsBoxesItem(TypedDict):
    name: str
    scorePermille: int
    x1: int
    y1: int
    x2: int
    y2: int



class Detections(TypedDict):
    deviceId: str
    boot: int
    captureSeq: int
    width: int
    height: int
    detectMs: int
    boxes: list[DetectionsBoxesItem]

DeviceCmdOp = Literal['SET_CONFIG', 'SET_STREAM', 'SPEAK', 'CALIBRATE', 'REBOOT', 'SPEAKER_ENROL', 'SPEAKER_ENROL_CANCEL', 'CAPTURE', 'SET_TIME', 'WIFI_SCAN', 'WIFI_JOIN', 'WIFI_FORGET', 'NAV_LOG', 'START_ACTIVITY']


class DeviceCmdStream(TypedDict):
    mode: int
    host: NotRequired[str]
    port: NotRequired[int]
    durationS: NotRequired[int]

DeviceCmdCaptureMode = Literal['PHOTO', 'PREVIEW', 'JOURNAL']


class DeviceCmd(TypedDict):
    op: DeviceCmdOp
    requestId: NotRequired[str]
    key: NotRequired[str]
    value: NotRequired[int]
    stream: NotRequired[DeviceCmdStream]
    text: NotRequired[str]
    speakerId: NotRequired[str]
    captureMode: NotRequired[DeviceCmdCaptureMode]
    utcMs: NotRequired[int]
    ssid: NotRequired[str]
    password: NotRequired[str]
    navLogS: NotRequired[int]
    activityId: NotRequired[str]



class EnrolText(TypedDict):
    version: int
    passages: list[str]

EntryEnd = Literal['DONE', 'STOPPED', 'TIMEOUT']


class Entry(TypedDict):
    activityId: str
    version: int
    startedMs: int
    step: int
    attempt: int
    end: NotRequired[EntryEnd]

EventKind = Literal['WAKE', 'COMMAND', 'REJECT', 'ERROR', 'CAPTURE', 'CONFIG']


class Event(TypedDict):
    deviceId: str
    seq: int
    kind: EventKind
    scorePermille: NotRequired[int]
    marginPermille: NotRequired[int]
    commandId: NotRequired[str]
    code: NotRequired[str]
    doaDeg: NotRequired[int]
    speakerPermille: NotRequired[int]
    speakerId: NotRequired[str]
    enrolCount: NotRequired[int]
    boot: NotRequired[int]
    captureSeq: NotRequired[int]
    imageBytes: NotRequired[int]
    saved: NotRequired[bool]
    ts: NotRequired[int]



class HardwarePartsItem(TypedDict):
    kind: str
    model: str
    count: int
    up: bool



class HardwarePinsItem(TypedDict):
    name: str
    gpio: int
    part: str



class Hardware(TypedDict):
    deviceId: str
    chip: str
    board: str
    flashBytes: NotRequired[int]
    psramBytes: NotRequired[int]
    parts: list[HardwarePartsItem]
    pins: list[HardwarePinsItem]

HeartbeatResetReason = Literal['UNKNOWN', 'POWERON', 'EXT', 'SW', 'PANIC', 'INT_WDT', 'TASK_WDT', 'WDT', 'DEEPSLEEP', 'BROWNOUT', 'SDIO', 'USB', 'JTAG', 'EFUSE', 'PWR_GLITCH', 'CPU_LOCKUP']


class HeartbeatHeadsetLink(TypedDict):
    rxTotal: int
    rxGood: int
    rxBad: int
    rxNone: int
    rxLost: int
    txTotal: int
    txLost: int



class HeartbeatClips(TypedDict):
    held: int
    wanted: int



class HeartbeatSd(TypedDict):
    mounted: bool
    totalMib: NotRequired[int]
    freeMib: NotRequired[int]
    pending: NotRequired[int]
    pruned: NotRequired[int]
    writeFailures: NotRequired[int]



class Heartbeat(TypedDict):
    deviceId: str
    fw: str
    models: NotRequired[str]
    vision: NotRequired[str]
    chip: NotRequired[str]
    board: NotRequired[str]
    uptimeS: int
    heapInternalFree: int
    heapInternalMin: int
    heapPsramFree: NotRequired[int]
    heapPsramMin: NotRequired[int]
    dmaOverflows: int
    framesDropped: int
    cleanDropped: int
    eventsDropped: int
    streamDropped: NotRequired[int]
    qCleanPeak: NotRequired[int]
    jsonArenaPeak: NotRequired[int]
    rssiDbm: NotRequired[int]
    coreLoadPct: NotRequired[list[int]]
    chipTempC: NotRequired[int]
    resetReason: NotRequired[HeartbeatResetReason]
    i2sReadErrors: NotRequired[int]
    ts: NotRequired[int]
    volumePercent: NotRequired[int]
    headsetLinked: NotRequired[bool]
    headsetLink: NotRequired[HeartbeatHeadsetLink]
    commandsVersion: NotRequired[int]
    activitiesVersion: NotRequired[int]
    clips: NotRequired[HeartbeatClips]
    sd: NotRequired[HeartbeatSd]

OtaManifestKind = Literal['FIRMWARE', 'MODELS', 'VISION']


class OtaManifest(TypedDict):
    kind: OtaManifestKind
    version: str
    url: str
    sha256: str
    sizeBytes: int

QualityReasonsItem = Literal['DARK', 'BRIGHT', 'BLURRY', 'NOTHING', 'SMALL', 'CUT']


class Quality(TypedDict):
    ok: bool
    reasons: list[QualityReasonsItem]
    brightness: int
    brightPermille: int
    sharpness: int
    mainPermille: NotRequired[int]
    checkMs: NotRequired[int]



class SensorsGps(TypedDict):
    hasFix: bool
    latE7: int
    lonE7: int
    satellites: int
    inView: int
    antennaOpen: bool
    hdopE1: NotRequired[int]
    fixQuality: NotRequired[int]
    mode: NotRequired[str]
    moving: NotRequired[bool]
    speedCmS: NotRequired[int]
    stillS: NotRequired[int]

SensorsPlaceSource = Literal['FUSED', 'STEPS', 'GPS']
SensorsPlaceMotion = Literal['STILL', 'STAND', 'WALK', 'RUN', 'RIDE', 'MOVE']


class SensorsPlaceCamera(TypedDict):
    pitchDe1: int
    rollDe1: int
    azimuthDe1: NotRequired[int]
    azimuthAccDe1: NotRequired[int]



class SensorsPlace(TypedDict):
    hasFix: bool
    latE7: int
    lonE7: int
    accuracyDm: int
    source: SensorsPlaceSource
    motion: NotRequired[SensorsPlaceMotion]
    stillS: NotRequired[int]
    steps: NotRequired[int]
    courseDe1: NotRequired[int]
    courseAccDe1: NotRequired[int]
    camera: NotRequired[SensorsPlaceCamera]
    altDm: NotRequired[int]
    altAccDm: NotRequired[int]



class SensorsIr(TypedDict):
    active: bool
    hits: int



class SensorsMotion(TypedDict):
    accelMg: list[int]
    gyroDpsE1: list[int]
    tempCE1: int



class SensorsAdc(TypedDict):
    channelsMv: list[int]



class Sensors(TypedDict):
    deviceId: str
    boot: int
    uptimeS: int
    utcMs: NotRequired[int]
    gps: SensorsGps
    place: NotRequired[SensorsPlace]
    ir: SensorsIr
    motion: NotRequired[SensorsMotion]
    adc: NotRequired[SensorsAdc]



class Record(TypedDict):
    capture: "Capture"
    detections: NotRequired["Detections"]
    quality: NotRequired["Quality"]
    sensors: NotRequired["Sensors"]
    entry: NotRequired["Entry"]

RecorderAnswerOp = Literal['ADD', 'EDIT', 'REMOVE', 'ENROL']
RecorderAnswerState = Literal['ADDED', 'EDITED', 'REMOVED', 'FULL', 'NOT_FOUND', 'NO_OWNER', 'REFUSED', 'OPENED']


class RecorderAnswer(TypedDict):
    op: RecorderAnswerOp
    state: RecorderAnswerState
    code: NotRequired[str]

RecorderAskOp = Literal['ADD', 'EDIT', 'REMOVE', 'ENROL']
RecorderAskGender = Literal['MALE', 'FEMALE']
RecorderAskRegion = Literal['BAC', 'TRUNG', 'NAM']


class RecorderAsk(TypedDict):
    op: RecorderAskOp
    code: NotRequired[str]
    name: NotRequired[str]
    gender: NotRequired[RecorderAskGender]
    region: NotRequired[RecorderAskRegion]
    birthYear: NotRequired[int]
    consent: NotRequired[bool]



class ResponsesResponsesItem(TypedDict):
    id: str
    text: str



class Responses(TypedDict):
    version: int
    responses: list[ResponsesResponsesItem]



class SamplePlanWork(TypedDict):
    phrases: int
    styles: int
    takes: int
    near: NotRequired[int]

SamplePlanPeopleItemGender = Literal['MALE', 'FEMALE']
SamplePlanPeopleItemRegion = Literal['BAC', 'TRUNG', 'NAM']


class SamplePlanPeopleItem(TypedDict):
    code: str
    name: str
    gender: NotRequired[SamplePlanPeopleItemGender]
    region: NotRequired[SamplePlanPeopleItemRegion]
    birthYear: NotRequired[int]
    voiceprint: NotRequired[bool]

SamplePlanItemsItemStyle = Literal['NORMAL', 'LOUD', 'SOFT', 'LOW_PITCH', 'HIGH_PITCH', 'FAR', 'NEAR']
SamplePlanItemsItemEnrol = Literal['COMMAND', 'PASSAGE']


class SamplePlanItemsItem(TypedDict):
    takeId: str
    person: int
    text: str
    style: SamplePlanItemsItemStyle
    take: int
    again: bool
    enrol: NotRequired[SamplePlanItemsItemEnrol]
    part: NotRequired[int]
    seconds: NotRequired[int]



class SamplePlanEnrol(TypedDict):
    person: int



class SamplePlan(TypedDict):
    version: int
    seconds: int
    work: NotRequired[SamplePlanWork]
    people: list[SamplePlanPeopleItem]
    items: list[SamplePlanItemsItem]
    enrol: NotRequired[SamplePlanEnrol]

SampleResultVerdict = Literal['ACCEPTED', 'REJECTED', 'REVIEW', 'FAILED']


class SampleResult(TypedDict):
    takeId: str
    verdict: SampleResultVerdict
    reason: NotRequired[str]
    heard: NotRequired[str]



class SpeakerRosterSpeakersItem(TypedDict):
    id: str
    name: str
    enrolled: bool



class SpeakerRoster(TypedDict):
    deviceId: str
    version: int
    check: bool
    speakers: list[SpeakerRosterSpeakersItem]
    enrollingId: NotRequired[str]
    enrolCount: NotRequired[int]



class SpeakerSetSpeakersItem(TypedDict):
    id: str
    name: str



class SpeakerSet(TypedDict):
    version: int
    check: bool
    speakers: list[SpeakerSetSpeakersItem]

StatusState = Literal['ONLINE', 'OFFLINE']
StatusLastOtaResult = Literal['NONE', 'OK', 'NO_LINK', 'FETCH_FAILED', 'SIZE_MISMATCH', 'SHA256_MISMATCH', 'IMAGE_INVALID', 'WRITE_FAILED', 'ROLLED_BACK', 'REFUSED']


class Status(TypedDict):
    deviceId: str
    state: StatusState
    fw: NotRequired[str]
    chip: NotRequired[str]
    board: NotRequired[str]
    project: NotRequired[str]
    features: NotRequired[list[str]]
    models: NotRequired[str]
    vision: NotRequired[str]
    ip: NotRequired[str]
    lastOtaResult: NotRequired[StatusLastOtaResult]
    otaProgressPct: NotRequired[int]

TelemetryState = Literal['LISTEN', 'COMMAND', 'REPLY']


class TelemetrySamplesItem(TypedDict):
    doaDeg: int
    doaConf: int
    vad: bool
    levelDbfs: int
    gainDb: int



class Telemetry(TypedDict):
    deviceId: str
    seq: int
    state: TelemetryState
    samples: list[TelemetrySamplesItem]

TranscriptSource = Literal['ASR', 'PHRASE', 'PERSON']


class TranscriptSegmentsItem(TypedDict):
    startMs: int
    endMs: int
    text: str



class TranscriptWordsItem(TypedDict):
    startMs: int
    endMs: int
    word: str
    segment: int



class Transcript(TypedDict):
    text: str
    source: TranscriptSource
    model: str
    segments: list[TranscriptSegmentsItem]
    words: list[TranscriptWordsItem]

WebActionOp = Literal['RECORD', 'STOP', 'PERSON_ADD', 'PERSON_EDIT', 'PERSON_REMOVE', 'SCAN', 'JOIN', 'FORGET', 'CLAIM', 'SET', 'BT_SEARCH', 'BT_PAIR', 'BT_DISCONNECT', 'BT_FORGET', 'ENROL', 'ENROL_START', 'ENROL_CANCEL']
WebActionKey = Literal['VOLUME']
WebActionGender = Literal['MALE', 'FEMALE']
WebActionRegion = Literal['BAC', 'TRUNG', 'NAM']


class WebAction(TypedDict):
    op: WebActionOp
    takeId: NotRequired[str]
    token: NotRequired[str]
    ssid: NotRequired[str]
    password: NotRequired[str]
    key: NotRequired[WebActionKey]
    value: NotRequired[int]
    address: NotRequired[str]
    code: NotRequired[str]
    name: NotRequired[str]
    gender: NotRequired[WebActionGender]
    region: NotRequired[WebActionRegion]
    birthYear: NotRequired[int]
    consent: NotRequired[bool]



class WebError(TypedDict):
    code: str



class WebLogin(TypedDict):
    pin: str



class WebSession(TypedDict):
    token: str
    expiresInS: int



class WebStateRecording(TypedDict):
    takeId: str
    elapsedMs: int
    seconds: int



class WebStateDone(TypedDict):
    takeId: str
    saved: bool
    sent: bool
    code: NotRequired[str]

WebStateWifiFailed = Literal['WRONG_PASSWORD', 'NO_NETWORK', 'TIMEOUT']


class WebStateWifiKnownItem(TypedDict):
    ssid: str
    secure: bool

WebStateWifiInfoSecurity = Literal['OPEN', 'WEP', 'WPA', 'WPA2', 'WPA3', 'WPA2_WPA3', 'OTHER']


class WebStateWifiInfo(TypedDict):
    netmask: str
    gateway: str
    dns: NotRequired[str]
    channel: int
    bssid: str
    security: WebStateWifiInfoSecurity



class WebStateWifi(TypedDict):
    ssid: str
    joined: bool
    ip: NotRequired[str]
    rssiDbm: NotRequired[int]
    ap: bool
    apSsid: NotRequired[str]
    apOffInS: NotRequired[int]
    scanning: bool
    trying: NotRequired[str]
    failed: NotRequired[WebStateWifiFailed]
    known: NotRequired[list[WebStateWifiKnownItem]]
    info: NotRequired[WebStateWifiInfo]



class WebStateNetworksItem(TypedDict):
    ssid: str
    rssiDbm: int
    secure: bool

WebStateClaimState = Literal['ASKING', 'OFFERED', 'OWNED', 'FAILED']


class WebStateClaim(TypedDict):
    state: WebStateClaimState
    url: NotRequired[str]
    expiresInS: NotRequired[int]

WebStatePersonOp = Literal['ADD', 'EDIT', 'REMOVE', 'ENROL']
WebStatePersonState = Literal['ASKING', 'ADDED', 'EDITED', 'REMOVED', 'FULL', 'NOT_FOUND', 'NO_OWNER', 'REFUSED', 'FAILED', 'OPENED']


class WebStatePerson(TypedDict):
    op: WebStatePersonOp
    state: WebStatePersonState
    code: NotRequired[str]



class WebStateSettings(TypedDict):
    volume: int
    volumeMin: int



class WebStateStatus(TypedDict):
    fw: str



class WebStateHeadsetDevicesItem(TypedDict):
    address: str
    name: str
    paired: bool
    connected: bool
    connecting: bool
    failed: bool
    batteryPercent: NotRequired[int]



class WebStateHeadset(TypedDict):
    searching: bool
    devices: list[WebStateHeadsetDevicesItem]

WebStateEnrolState = Literal['LISTENING', 'DONE', 'ENDED']


class WebStateEnrol(TypedDict):
    checks: bool
    records: bool
    enrolled: list[str]
    code: NotRequired[str]
    count: NotRequired[int]
    need: NotRequired[int]
    state: NotRequired[WebStateEnrolState]



class WebState(TypedDict):
    deviceId: str
    online: bool
    plan: NotRequired["SamplePlan"]
    recording: NotRequired[WebStateRecording]
    done: NotRequired[WebStateDone]
    results: list["SampleResult"]
    pinSet: bool
    wifi: WebStateWifi
    networks: NotRequired[list[WebStateNetworksItem]]
    claim: NotRequired[WebStateClaim]
    person: NotRequired[WebStatePerson]
    settings: WebStateSettings
    status: WebStateStatus
    headset: NotRequired[WebStateHeadset]
    enrol: NotRequired[WebStateEnrol]

WifiStateInfoSecurity = Literal['OPEN', 'WEP', 'WPA', 'WPA2', 'WPA3', 'WPA2_WPA3', 'OTHER']


class WifiStateInfo(TypedDict):
    netmask: str
    gateway: str
    dns: NotRequired[str]
    channel: int
    bssid: str
    security: WifiStateInfoSecurity



class WifiStateKnownItem(TypedDict):
    ssid: str
    secure: bool



class WifiStateNetworksItem(TypedDict):
    ssid: str
    rssiDbm: int
    secure: bool

WifiStateLastOp = Literal['JOIN', 'FORGET']
WifiStateLastResult = Literal['OK', 'WRONG_PASSWORD', 'NO_NETWORK', 'TIMEOUT', 'NO_SERVER', 'REFUSED', 'BUSY']


class WifiStateLast(TypedDict):
    op: WifiStateLastOp
    ssid: str
    result: WifiStateLastResult



class WifiState(TypedDict):
    deviceId: str
    joined: bool
    ssid: NotRequired[str]
    ip: NotRequired[str]
    rssiDbm: NotRequired[int]
    info: NotRequired[WifiStateInfo]
    known: list[WifiStateKnownItem]
    networks: list[WifiStateNetworksItem]
    scanning: bool
    last: NotRequired[WifiStateLast]


# Every schema as parsed JSON, for host/ to validate what boards send (KEHOACH 7.7).
SCHEMAS: dict[str, dict] = {
    'ack': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/ack',
     'title': 'ack',
     'description': "The server keeps every part one capture's record names, or one whole card file: the board may "
                    "drop that capture's or that file's pending mark. A capture's ack carries its captureSeq, a "
                    "file's its kind and fileSeq (KEHOACH 3.20).",
     'type': 'object',
     'additionalProperties': False,
     'required': ['boot'],
     'properties': {'boot': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'captureSeq': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'kind': {'type': 'string', 'enum': ['NAV', 'TRACK'], 'maxLength': 5},
                    'fileSeq': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295}},
     'allOf': [{'if': {'properties': {'kind': {'const': 'NAV'}}}, 'then': {'required': ['fileSeq']}},
               {'if': {'properties': {'kind': {'const': 'TRACK'}}}, 'then': {'required': ['fileSeq']}}]},
    'activity_set': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/activity_set',
     'title': 'activity_set',
     'description': 'The kinds of work a board guides a journal entry through (KEHOACH 3.22), each a list of '
                    "actions taken in order: a picture, or a spoken note. names lists detect's class names once "
                    "and a picture's names index it, none asking for no object; checks holds quality's reasons as "
                    "bits, in that enum's order; skipAfter is how many pictures may fall short before the action "
                    'can be skipped, 0 at any time, absent never; a clip is the first eight hex digits of its '
                    "WAV's sha256, absent while nobody has spoken it. While it holds any activity the board "
                    'listens for these alone, and for its command set when it holds none. Retained; version grows '
                    'with every send.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['version', 'names', 'lines', 'activities'],
     'properties': {'version': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                    'names': {'type': 'array',
                              'maxItems': 16,
                              'items': {'type': 'string',
                                        'pattern': '^[^\\u0000-\\u001f]{1,31}$',
                                        'maxLength': 31}},
                    'lines': {'type': 'object',
                              'additionalProperties': False,
                              'required': [],
                              'properties': {'good': {'type': 'string', 'pattern': '^[0-9a-f]{8}$', 'maxLength': 8},
                                             'dark': {'type': 'string', 'pattern': '^[0-9a-f]{8}$', 'maxLength': 8},
                                             'bright': {'type': 'string',
                                                        'pattern': '^[0-9a-f]{8}$',
                                                        'maxLength': 8},
                                             'blurry': {'type': 'string',
                                                        'pattern': '^[0-9a-f]{8}$',
                                                        'maxLength': 8},
                                             'small': {'type': 'string',
                                                       'pattern': '^[0-9a-f]{8}$',
                                                       'maxLength': 8},
                                             'cut': {'type': 'string', 'pattern': '^[0-9a-f]{8}$', 'maxLength': 8},
                                             'skip': {'type': 'string', 'pattern': '^[0-9a-f]{8}$', 'maxLength': 8},
                                             'stopped': {'type': 'string',
                                                         'pattern': '^[0-9a-f]{8}$',
                                                         'maxLength': 8},
                                             'unfinished': {'type': 'string',
                                                            'pattern': '^[0-9a-f]{8}$',
                                                            'maxLength': 8},
                                             'shooting': {'type': 'string',
                                                          'pattern': '^[0-9a-f]{8}$',
                                                          'maxLength': 8},
                                             'skipped': {'type': 'string',
                                                         'pattern': '^[0-9a-f]{8}$',
                                                         'maxLength': 8},
                                             'skip_later': {'type': 'string',
                                                            'pattern': '^[0-9a-f]{8}$',
                                                            'maxLength': 8},
                                             'skip_never': {'type': 'string',
                                                            'pattern': '^[0-9a-f]{8}$',
                                                            'maxLength': 8},
                                             'updating': {'type': 'string',
                                                          'pattern': '^[0-9a-f]{8}$',
                                                          'maxLength': 8}}},
                    'activities': {'type': 'array',
                                   'maxItems': 12,
                                   'items': {'type': 'object',
                                             'additionalProperties': False,
                                             'required': ['id', 'text', 'actions'],
                                             'properties': {'id': {'type': 'string',
                                                                   'pattern': '^[a-z0-9_]{1,32}$',
                                                                   'maxLength': 32},
                                                            'text': {'type': 'string',
                                                                     'minLength': 1,
                                                                     'maxLength': 32},
                                                            'openClip': {'type': 'string',
                                                                         'pattern': '^[0-9a-f]{8}$',
                                                                         'maxLength': 8},
                                                            'doneClip': {'type': 'string',
                                                                         'pattern': '^[0-9a-f]{8}$',
                                                                         'maxLength': 8},
                                                            'actions': {'type': 'array',
                                                                        'minItems': 1,
                                                                        'maxItems': 5,
                                                                        'items': {'type': 'object',
                                                                                  'additionalProperties': False,
                                                                                  'required': ['kind',
                                                                                               'names',
                                                                                               'checks'],
                                                                                  'properties': {'kind': {'enum': ['PHOTO',
                                                                                                                   'NOTE']},
                                                                                                 'names': {'type': 'array',
                                                                                                           'maxItems': 4,
                                                                                                           'items': {'type': 'integer',
                                                                                                                     'minimum': 0,
                                                                                                                     'maximum': 15}},
                                                                                                 'checks': {'type': 'integer',
                                                                                                            'minimum': 0,
                                                                                                            'maximum': 63},
                                                                                                 'skipAfter': {'type': 'integer',
                                                                                                               'minimum': 0,
                                                                                                               'maximum': 9},
                                                                                                 'askClip': {'type': 'string',
                                                                                                             'pattern': '^[0-9a-f]{8}$',
                                                                                                             'maxLength': 8},
                                                                                                 'missingClip': {'type': 'string',
                                                                                                                 'pattern': '^[0-9a-f]{8}$',
                                                                                                                 'maxLength': 8}}}}}}}}},
    'board_ticket': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/board_ticket',
     'title': 'board_ticket',
     'description': "The board's own broker ticket (KEHOACH 10.6): a JWT the api signed for this deviceId, kept in "
                    'NVS device/mqtt_pass and used as the MQTT password from the next connect; expiresAt in Unix '
                    'seconds.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['token', 'expiresAt'],
     'properties': {'token': {'type': 'string',
                              'minLength': 16,
                              'maxLength': 512,
                              'pattern': '^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$'},
                    'expiresAt': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295}}},
    'capture': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/capture',
     'title': 'capture',
     'description': 'One capture of board C, any of its commands: its full picture and, for a journal entry, its '
                    'voice note, named by boot and seq; utcMs is the Unix ms of uptimeMs once the board has a '
                    'clock, from GPS or the host, filled in later on the card when the clock came after the '
                    'capture. Every capture runs detect; mode DETECT is a PHOTO, left on a card by firmware that '
                    "ran detect on request only. Mode SAMPLE is a sample recorded on the board's own page: no "
                    "picture, its WAV the note, sampleId the takeId of the board's work (KEHOACH 3.19, 10.7).",
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId',
                  'boot',
                  'captureSeq',
                  'mode',
                  'uptimeMs',
                  'sentBoot',
                  'sentUptimeMs',
                  'late',
                  'imageBytes',
                  'sent',
                  'saved',
                  'noteMs',
                  'noteBytes',
                  'noteDropped',
                  'noteSaved'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'boot': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'captureSeq': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'mode': {'enum': ['PHOTO', 'DETECT', 'JOURNAL', 'SAMPLE']},
                    'uptimeMs': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'sentBoot': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'sentUptimeMs': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'late': {'type': 'boolean'},
                    'imageBytes': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'sent': {'type': 'boolean'},
                    'saved': {'type': 'boolean'},
                    'noteMs': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'noteBytes': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'noteDropped': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'noteSaved': {'type': 'boolean'},
                    'utcMs': {'type': 'integer', 'minimum': 0, 'maximum': 9007199254740991},
                    'sampleId': {'type': 'string', 'pattern': '^[A-Za-z0-9-]{1,36}$', 'maxLength': 36}}},
    'claim_ask': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/claim_ask',
     'title': 'claim_ask',
     'description': "A board asks for the link its owner-to-be opens to take it, when somebody on the board's own "
                    'page asks (KEHOACH 10.6).',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32}}},
    'claim_offer': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/claim_offer',
     'title': 'claim_offer',
     'description': "The server's answer to claim_ask: a one-use link and how long it stands, or OWNED when the "
                    'board already has an owner (KEHOACH 10.6).',
     'type': 'object',
     'additionalProperties': False,
     'required': ['state'],
     'properties': {'state': {'enum': ['OFFERED', 'OWNED']},
                    'url': {'type': 'string', 'minLength': 1, 'maxLength': 255},
                    'expiresInS': {'type': 'integer', 'minimum': 1, 'maximum': 604800}},
     'allOf': [{'if': {'properties': {'state': {'const': 'OFFERED'}}, 'required': ['state']},
                'then': {'required': ['url', 'expiresInS']}}]},
    'clip_ask': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/clip_ask',
     'title': 'clip_ask',
     'description': 'A board asks for one chunk of a voice clip its activity_set names (KEHOACH 3.22): index '
                    "counts chunks of journal.yaml's clips.payload_bytes; the answer comes on down/clip, its seq "
                    "the clip's eight digits as a number.",
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'clip', 'index'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'clip': {'type': 'string', 'pattern': '^[0-9a-f]{8}$', 'maxLength': 8},
                    'index': {'type': 'integer', 'minimum': 0, 'maximum': 65535}}},
    'command_set': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/command_set',
     'title': 'command_set',
     'description': 'The closed set of commands a board recognises, one line of text per command. A board that '
                    'holds kinds of work keeps the set and listens for none of it (KEHOACH 3.22). clip is the '
                    'first eight hex digits of the sha256 of the WAV that answers the command, absent for one '
                    'answered with a tone.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['version', 'commands'],
     'properties': {'version': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                    'commands': {'type': 'array',
                                 'minItems': 1,
                                 'maxItems': 64,
                                 'items': {'type': 'object',
                                           'additionalProperties': False,
                                           'required': ['id', 'text'],
                                           'properties': {'id': {'type': 'string',
                                                                 'pattern': '^[a-z0-9_]{1,32}$',
                                                                 'maxLength': 32},
                                                          'text': {'type': 'string',
                                                                   'minLength': 1,
                                                                   'maxLength': 64},
                                                          'response': {'type': 'string',
                                                                       'pattern': '^[a-z0-9_]{1,32}$',
                                                                       'maxLength': 32},
                                                          'clip': {'type': 'string',
                                                                   'pattern': '^[0-9a-f]{8}$',
                                                                   'maxLength': 8}}}}}},
    'detections': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/detections',
     'title': 'detections',
     'description': 'The boxes detect found in one capture, in the pixels of the picture it ran on.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'boot', 'captureSeq', 'width', 'height', 'detectMs', 'boxes'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'boot': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'captureSeq': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'width': {'type': 'integer', 'minimum': 1, 'maximum': 65535},
                    'height': {'type': 'integer', 'minimum': 1, 'maximum': 65535},
                    'detectMs': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'boxes': {'type': 'array',
                              'maxItems': 32,
                              'items': {'type': 'object',
                                        'additionalProperties': False,
                                        'required': ['name', 'scorePermille', 'x1', 'y1', 'x2', 'y2'],
                                        'properties': {'name': {'type': 'string',
                                                                'pattern': '^[^\\u0000-\\u001f]{1,31}$',
                                                                'maxLength': 31},
                                                       'scorePermille': {'type': 'integer',
                                                                         'minimum': 0,
                                                                         'maximum': 1000},
                                                       'x1': {'type': 'integer', 'minimum': 0, 'maximum': 65535},
                                                       'y1': {'type': 'integer', 'minimum': 0, 'maximum': 65535},
                                                       'x2': {'type': 'integer', 'minimum': 0, 'maximum': 65535},
                                                       'y2': {'type': 'integer',
                                                              'minimum': 0,
                                                              'maximum': 65535}}}}}},
    'device_cmd': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/device_cmd',
     'title': 'device_cmd',
     'description': "One instruction from the host to a board. SET_TIME carries the host's clock at sending, Unix "
                    "ms (KEHOACH 3.19). WIFI_SCAN, WIFI_JOIN and WIFI_FORGET set the board's Wi-Fi from afar "
                    "(KEHOACH 10.6); WIFI_JOIN's password, printable ASCII, empty for an open network or one it "
                    'remembers, crosses the server once and is never kept. NAV_LOG records the raw IMU and GPS '
                    'stream to the card for navLogS seconds, 0 stops it (KEHOACH 3.20). START_ACTIVITY begins a '
                    'guided journal entry as its phrase does (KEHOACH 3.22).',
     'type': 'object',
     'additionalProperties': False,
     'required': ['op'],
     'properties': {'op': {'enum': ['SET_CONFIG',
                                    'SET_STREAM',
                                    'SPEAK',
                                    'CALIBRATE',
                                    'REBOOT',
                                    'SPEAKER_ENROL',
                                    'SPEAKER_ENROL_CANCEL',
                                    'CAPTURE',
                                    'SET_TIME',
                                    'WIFI_SCAN',
                                    'WIFI_JOIN',
                                    'WIFI_FORGET',
                                    'NAV_LOG',
                                    'START_ACTIVITY']},
                    'requestId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{1,16}$', 'maxLength': 16},
                    'key': {'type': 'string', 'pattern': '^[a-z0-9_]{1,15}/[a-z0-9_]{1,15}$', 'maxLength': 31},
                    'value': {'type': 'integer', 'minimum': -2147483648, 'maximum': 2147483647},
                    'stream': {'type': 'object',
                               'additionalProperties': False,
                               'required': ['mode'],
                               'properties': {'mode': {'type': 'integer', 'minimum': 0, 'maximum': 4},
                                              'host': {'type': 'string',
                                                       'pattern': '^[A-Za-z0-9.-]{1,64}$',
                                                       'maxLength': 64},
                                              'port': {'type': 'integer', 'minimum': 1, 'maximum': 65535},
                                              'durationS': {'type': 'integer', 'minimum': 1, 'maximum': 3600}}},
                    'text': {'type': 'string', 'minLength': 1, 'maxLength': 128},
                    'speakerId': {'type': 'string', 'pattern': '^spk_[0-9]{3,5}$', 'maxLength': 9},
                    'captureMode': {'enum': ['PHOTO', 'PREVIEW', 'JOURNAL']},
                    'utcMs': {'type': 'integer', 'minimum': 0, 'maximum': 9007199254740991},
                    'ssid': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                    'password': {'type': 'string', 'pattern': '^[ -~]{0,64}$', 'maxLength': 64},
                    'navLogS': {'type': 'integer', 'minimum': 0, 'maximum': 7200},
                    'activityId': {'type': 'string', 'pattern': '^[a-z0-9_]{1,32}$', 'maxLength': 32}},
     'allOf': [{'if': {'properties': {'op': {'const': 'SET_CONFIG'}}}, 'then': {'required': ['key', 'value']}},
               {'if': {'properties': {'op': {'const': 'SET_STREAM'}}}, 'then': {'required': ['stream']}},
               {'if': {'properties': {'op': {'const': 'SPEAK'}}}, 'then': {'required': ['text']}},
               {'if': {'properties': {'op': {'const': 'SPEAKER_ENROL'}}}, 'then': {'required': ['speakerId']}},
               {'if': {'properties': {'op': {'const': 'CAPTURE'}}}, 'then': {'required': ['captureMode']}},
               {'if': {'properties': {'op': {'const': 'SET_TIME'}}}, 'then': {'required': ['utcMs']}},
               {'if': {'properties': {'op': {'const': 'WIFI_JOIN'}}}, 'then': {'required': ['ssid']}},
               {'if': {'properties': {'op': {'const': 'WIFI_FORGET'}}}, 'then': {'required': ['ssid']}},
               {'if': {'properties': {'op': {'const': 'NAV_LOG'}}}, 'then': {'required': ['navLogS']}},
               {'if': {'properties': {'op': {'const': 'START_ACTIVITY'}}}, 'then': {'required': ['activityId']}}]},
    'enrol_text': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/enrol_text',
     'title': 'enrol_text',
     'description': "The passages a person reads on the board's page to enrol their voice (KEHOACH 10.18), in "
                    'order; version is the Unix second they were last edited. Retained; a board with a card keeps '
                    "the message whole as the page's GET /api/enrol.",
     'type': 'object',
     'additionalProperties': False,
     'required': ['version', 'passages'],
     'properties': {'version': {'type': 'integer', 'minimum': 1, 'maximum': 4294967295},
                    'passages': {'type': 'array',
                                 'minItems': 1,
                                 'maxItems': 3,
                                 'items': {'type': 'string', 'minLength': 1, 'maxLength': 400}}}},
    'entry': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/entry',
     'title': 'entry',
     'description': 'Which guided journal entry a capture belongs to and where in it (KEHOACH 3.22): the kind of '
                    'work, the version of the activity_set it ran, the uptimeMs it began at, which with deviceId '
                    'and boot names the entry, the action it answers, counted from 0, and which try of that action '
                    "it was; step is the number of actions for a record that only closes. end, on the entry's last "
                    'capture, says how it closed.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['activityId', 'version', 'startedMs', 'step', 'attempt'],
     'properties': {'activityId': {'type': 'string', 'pattern': '^[a-z0-9_]{1,32}$', 'maxLength': 32},
                    'version': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                    'startedMs': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'step': {'type': 'integer', 'minimum': 0, 'maximum': 5},
                    'attempt': {'type': 'integer', 'minimum': 0, 'maximum': 255},
                    'end': {'enum': ['DONE', 'STOPPED', 'TIMEOUT']}}},
    'event': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/event',
     'title': 'event',
     'description': 'Something the board did: a wake word, a command, a rejection, an error code, a capture, or a '
                    'setting kept: CONFIG names the NVS key it wrote as NAMESPACE_KEY in code (WEB_PIN for '
                    'web/pin), never its value.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'seq', 'kind'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'seq': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'kind': {'enum': ['WAKE', 'COMMAND', 'REJECT', 'ERROR', 'CAPTURE', 'CONFIG']},
                    'scorePermille': {'type': 'integer', 'minimum': 0, 'maximum': 1000},
                    'marginPermille': {'type': 'integer', 'minimum': 0, 'maximum': 1000},
                    'commandId': {'type': 'string', 'pattern': '^[a-z0-9_]{1,32}$', 'maxLength': 32},
                    'code': {'type': 'string', 'pattern': '^[A-Z0-9_]{1,32}$', 'maxLength': 32},
                    'doaDeg': {'type': 'integer', 'minimum': -1, 'maximum': 180},
                    'speakerPermille': {'type': 'integer', 'minimum': -1000, 'maximum': 1000},
                    'speakerId': {'type': 'string', 'pattern': '^spk_[0-9]{3,5}$', 'maxLength': 9},
                    'enrolCount': {'type': 'integer', 'minimum': 1, 'maximum': 255},
                    'boot': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'captureSeq': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'imageBytes': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'saved': {'type': 'boolean'},
                    'ts': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295}},
     'allOf': [{'if': {'properties': {'kind': {'const': 'WAKE'}}}, 'then': {'required': ['scorePermille']}},
               {'if': {'properties': {'kind': {'const': 'COMMAND'}}},
                'then': {'required': ['commandId', 'scorePermille', 'marginPermille']}},
               {'if': {'properties': {'kind': {'const': 'REJECT'}}}, 'then': {'required': ['code']}},
               {'if': {'properties': {'kind': {'const': 'ERROR'}}}, 'then': {'required': ['code']}},
               {'if': {'properties': {'kind': {'const': 'CAPTURE'}}},
                'then': {'required': ['boot', 'captureSeq', 'imageBytes', 'saved']}},
               {'if': {'properties': {'kind': {'const': 'CONFIG'}}}, 'then': {'required': ['code']}}]},
    'hardware': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/hardware',
     'title': 'hardware',
     'description': 'What a board is made of and where each part sits, sent retained on every connect after '
                    'up/status (KEHOACH 10.6).',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'chip', 'board', 'parts', 'pins'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'chip': {'type': 'string', 'pattern': '^esp32[a-z0-9]{0,8}$', 'maxLength': 13},
                    'board': {'type': 'string', 'pattern': '^[A-Z]$', 'maxLength': 1},
                    'flashBytes': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'psramBytes': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'parts': {'type': 'array',
                              'maxItems': 16,
                              'items': {'type': 'object',
                                        'additionalProperties': False,
                                        'required': ['kind', 'model', 'count', 'up'],
                                        'properties': {'kind': {'type': 'string',
                                                                'pattern': '^[a-z][a-z0-9_]{1,11}$',
                                                                'maxLength': 12},
                                                       'model': {'type': 'string',
                                                                 'pattern': '^[A-Za-z0-9 ._+-]{1,20}$',
                                                                 'maxLength': 20},
                                                       'count': {'type': 'integer', 'minimum': 1, 'maximum': 8},
                                                       'up': {'type': 'boolean',
                                                              'description': 'Its driver came up at boot.'}}}},
                    'pins': {'type': 'array',
                             'maxItems': 40,
                             'items': {'type': 'object',
                                       'additionalProperties': False,
                                       'required': ['name', 'gpio', 'part'],
                                       'properties': {'name': {'type': 'string',
                                                               'pattern': '^[A-Z][A-Z0-9_]{1,11}$',
                                                               'maxLength': 12},
                                                      'gpio': {'type': 'integer', 'minimum': 0, 'maximum': 63},
                                                      'part': {'type': 'string',
                                                               'pattern': '^[a-z][a-z0-9_]{1,11}$',
                                                               'maxLength': 12}}}}}},
    'heartbeat': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/heartbeat',
     'title': 'heartbeat',
     'description': 'Health of a board every heartbeat_interval_s: memory, dropped frames, queue peaks, and the SD '
                    'card where there is one. commandsVersion and activitiesVersion are the versions of the sets '
                    'it holds, which tell one sent from one taken (KEHOACH 10.17).',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId',
                  'fw',
                  'uptimeS',
                  'heapInternalFree',
                  'heapInternalMin',
                  'dmaOverflows',
                  'framesDropped',
                  'cleanDropped',
                  'eventsDropped'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'fw': {'type': 'string', 'pattern': '^[0-9A-Za-z._+-]{1,32}$', 'maxLength': 32},
                    'models': {'type': 'string', 'pattern': '^[0-9A-Za-z._+-]{1,32}$', 'maxLength': 32},
                    'vision': {'type': 'string', 'pattern': '^[0-9A-Za-z._+-]{1,32}$', 'maxLength': 32},
                    'chip': {'type': 'string', 'pattern': '^esp32[a-z0-9]{0,8}$', 'maxLength': 13},
                    'board': {'type': 'string', 'pattern': '^[A-Z]$', 'maxLength': 1},
                    'uptimeS': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'heapInternalFree': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'heapInternalMin': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'heapPsramFree': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'heapPsramMin': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'dmaOverflows': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'framesDropped': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'cleanDropped': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'eventsDropped': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'streamDropped': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'qCleanPeak': {'type': 'integer', 'minimum': 0, 'maximum': 65535},
                    'jsonArenaPeak': {'type': 'integer', 'minimum': 0, 'maximum': 262144},
                    'rssiDbm': {'type': 'integer', 'minimum': -127, 'maximum': 0},
                    'coreLoadPct': {'type': 'array',
                                    'maxItems': 2,
                                    'items': {'type': 'integer', 'minimum': 0, 'maximum': 100}},
                    'chipTempC': {'type': 'integer', 'minimum': -40, 'maximum': 125},
                    'resetReason': {'enum': ['UNKNOWN',
                                             'POWERON',
                                             'EXT',
                                             'SW',
                                             'PANIC',
                                             'INT_WDT',
                                             'TASK_WDT',
                                             'WDT',
                                             'DEEPSLEEP',
                                             'BROWNOUT',
                                             'SDIO',
                                             'USB',
                                             'JTAG',
                                             'EFUSE',
                                             'PWR_GLITCH',
                                             'CPU_LOCKUP']},
                    'i2sReadErrors': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'ts': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'volumePercent': {'type': 'integer', 'minimum': 0, 'maximum': 100},
                    'headsetLinked': {'type': 'boolean',
                                      'description': 'Whether the Bluetooth headset of a board that hears and '
                                                     'speaks through one alone is linked (repo esp-sr-s31): false, '
                                                     'it hears nothing.'},
                    'headsetLink': {'type': 'object',
                                    'description': "Voice packets of the headset's channels since boot "
                                                   '(esp_hf_ag_pkt_stat_nums_get, repo esp-sr-s31): received, '
                                                   'received whole, received with errors, never received, partly '
                                                   'lost; sent, sent and lost.',
                                    'additionalProperties': False,
                                    'required': ['rxTotal',
                                                 'rxGood',
                                                 'rxBad',
                                                 'rxNone',
                                                 'rxLost',
                                                 'txTotal',
                                                 'txLost'],
                                    'properties': {'rxTotal': {'type': 'integer',
                                                               'minimum': 0,
                                                               'maximum': 4294967295},
                                                   'rxGood': {'type': 'integer',
                                                              'minimum': 0,
                                                              'maximum': 4294967295},
                                                   'rxBad': {'type': 'integer',
                                                             'minimum': 0,
                                                             'maximum': 4294967295},
                                                   'rxNone': {'type': 'integer',
                                                              'minimum': 0,
                                                              'maximum': 4294967295},
                                                   'rxLost': {'type': 'integer',
                                                              'minimum': 0,
                                                              'maximum': 4294967295},
                                                   'txTotal': {'type': 'integer',
                                                               'minimum': 0,
                                                               'maximum': 4294967295},
                                                   'txLost': {'type': 'integer',
                                                              'minimum': 0,
                                                              'maximum': 4294967295}}},
                    'commandsVersion': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                    'activitiesVersion': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                    'clips': {'type': 'object',
                              'description': 'The voice clips its command set and its activity_set name (KEHOACH '
                                             '3.22): how many are on the card, of how many.',
                              'additionalProperties': False,
                              'required': ['held', 'wanted'],
                              'properties': {'held': {'type': 'integer', 'minimum': 0, 'maximum': 65535},
                                             'wanted': {'type': 'integer', 'minimum': 0, 'maximum': 65535}}},
                    'sd': {'type': 'object',
                           'description': 'The SD card of a board with a slot (KEHOACH 3.19): mounted or not, its '
                                          'size and free space in MiB, entries still to send, entries pruned to '
                                          'free space and card writes failed since boot.',
                           'additionalProperties': False,
                           'required': ['mounted'],
                           'properties': {'mounted': {'type': 'boolean'},
                                          'totalMib': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                                          'freeMib': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                                          'pending': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                                          'pruned': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                                          'writeFailures': {'type': 'integer',
                                                            'minimum': 0,
                                                            'maximum': 4294967295}}}}},
    'ota_manifest': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/ota_manifest',
     'title': 'ota_manifest',
     'description': 'Where to fetch a firmware or model image and how to check it.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['kind', 'version', 'url', 'sha256', 'sizeBytes'],
     'properties': {'kind': {'enum': ['FIRMWARE', 'MODELS', 'VISION']},
                    'version': {'type': 'string', 'pattern': '^[0-9A-Za-z._+-]{1,32}$', 'maxLength': 32},
                    'url': {'type': 'string', 'pattern': '^https?://[!-~]{1,248}$', 'maxLength': 256},
                    'sha256': {'type': 'string', 'pattern': '^[0-9a-f]{64}$', 'maxLength': 64},
                    'sizeBytes': {'type': 'integer', 'minimum': 1, 'maximum': 4294967295}}},
    'quality': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/quality',
     'title': 'quality',
     'description': 'The check of a picture just taken, on the frame detect ran on (KEHOACH 3.19): whether it '
                    "falls short, why, in the rules' order, and its numbers. mainPermille is the share of the "
                    "picture detect's biggest box covers, absent with no box or no detect; checkMs is how long the "
                    'check took on the board, absent from firmware before 0.1.14.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['ok', 'reasons', 'brightness', 'brightPermille', 'sharpness'],
     'properties': {'ok': {'type': 'boolean'},
                    'reasons': {'type': 'array',
                                'maxItems': 6,
                                'items': {'type': 'string',
                                          'enum': ['DARK', 'BRIGHT', 'BLURRY', 'NOTHING', 'SMALL', 'CUT'],
                                          'pattern': '^[A-Z]{1,7}$',
                                          'maxLength': 7}},
                    'brightness': {'type': 'integer', 'minimum': 0, 'maximum': 255},
                    'brightPermille': {'type': 'integer', 'minimum': 0, 'maximum': 1000},
                    'sharpness': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'mainPermille': {'type': 'integer', 'minimum': 0, 'maximum': 1000},
                    'checkMs': {'type': 'integer', 'minimum': 0, 'maximum': 65535}}},
    'sensors': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/sensors',
     'title': 'sensors',
     'description': "Board C's peripherals beside the camera. A device that failed at boot leaves its object out; "
                    'utcMs is the Unix ms of the reading once the board has a clock, from GPS or the host; gps '
                    'carries hdopE1 and fixQuality when GGA has them, mode when RMC has it, all unfiltered, and '
                    "speedCmS, the receiver's own speed over ground, when the latest RMC with a fix has it. With "
                    'hasFix, latE7 and lonE7 are the place the board holds while it stands or its latest kept fix '
                    'while it moves, moving says which of the two it is, and stillS, there only while the board '
                    "stands, is how long that place has been held (KEHOACH 3.19). place is the helmet camera's "
                    'fused place of KEHOACH 3.20: hasFix with latE7, lonE7 and accuracyDm, the radius holding 68 % '
                    'of its error; source FUSED while a fix kept within nav.fuse.fused_s backs it, STEPS while '
                    'steps carry it without one, GPS on the GPS-only path of a board without a working IMU, which '
                    "leaves motion, steps, course and camera out; motion, the wearer's state, and stillS while "
                    'resting; steps since boot; courseDe1 with courseAccDe1 once the walking or riding course is '
                    "known; camera with the picture's pitchDe1 and rollDe1, and azimuthDe1 with azimuthAccDe1 when "
                    "the camera's heading is sure enough; altDm with altAccDm once a GGA gave an altitude.",
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'boot', 'uptimeS', 'gps', 'ir'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'boot': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'uptimeS': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'utcMs': {'type': 'integer', 'minimum': 0, 'maximum': 9007199254740991},
                    'gps': {'type': 'object',
                            'additionalProperties': False,
                            'required': ['hasFix', 'latE7', 'lonE7', 'satellites', 'inView', 'antennaOpen'],
                            'properties': {'hasFix': {'type': 'boolean'},
                                           'latE7': {'type': 'integer',
                                                     'minimum': -900000000,
                                                     'maximum': 900000000},
                                           'lonE7': {'type': 'integer',
                                                     'minimum': -1800000000,
                                                     'maximum': 1800000000},
                                           'satellites': {'type': 'integer', 'minimum': 0, 'maximum': 255},
                                           'inView': {'type': 'integer', 'minimum': 0, 'maximum': 255},
                                           'antennaOpen': {'type': 'boolean'},
                                           'hdopE1': {'type': 'integer', 'minimum': 0, 'maximum': 9999},
                                           'fixQuality': {'type': 'integer', 'minimum': 0, 'maximum': 9},
                                           'mode': {'type': 'string', 'pattern': '^[A-Z]$', 'maxLength': 1},
                                           'moving': {'type': 'boolean'},
                                           'speedCmS': {'type': 'integer', 'minimum': 0, 'maximum': 65535},
                                           'stillS': {'type': 'integer', 'minimum': 0, 'maximum': 2147483647}}},
                    'place': {'type': 'object',
                              'additionalProperties': False,
                              'required': ['hasFix', 'latE7', 'lonE7', 'accuracyDm', 'source'],
                              'properties': {'hasFix': {'type': 'boolean'},
                                             'latE7': {'type': 'integer',
                                                       'minimum': -900000000,
                                                       'maximum': 900000000},
                                             'lonE7': {'type': 'integer',
                                                       'minimum': -1800000000,
                                                       'maximum': 1800000000},
                                             'accuracyDm': {'type': 'integer', 'minimum': 0, 'maximum': 1000000},
                                             'source': {'type': 'string',
                                                        'enum': ['FUSED', 'STEPS', 'GPS'],
                                                        'maxLength': 5},
                                             'motion': {'type': 'string',
                                                        'enum': ['STILL', 'STAND', 'WALK', 'RUN', 'RIDE', 'MOVE'],
                                                        'maxLength': 5},
                                             'stillS': {'type': 'integer', 'minimum': 0, 'maximum': 2147483647},
                                             'steps': {'type': 'integer', 'minimum': 0, 'maximum': 2147483647},
                                             'courseDe1': {'type': 'integer', 'minimum': 0, 'maximum': 3599},
                                             'courseAccDe1': {'type': 'integer', 'minimum': 0, 'maximum': 1800},
                                             'camera': {'type': 'object',
                                                        'additionalProperties': False,
                                                        'required': ['pitchDe1', 'rollDe1'],
                                                        'properties': {'pitchDe1': {'type': 'integer',
                                                                                    'minimum': -900,
                                                                                    'maximum': 900},
                                                                       'rollDe1': {'type': 'integer',
                                                                                   'minimum': -1800,
                                                                                   'maximum': 1800},
                                                                       'azimuthDe1': {'type': 'integer',
                                                                                      'minimum': 0,
                                                                                      'maximum': 3599},
                                                                       'azimuthAccDe1': {'type': 'integer',
                                                                                         'minimum': 0,
                                                                                         'maximum': 1800}}},
                                             'altDm': {'type': 'integer', 'minimum': -100000, 'maximum': 1000000},
                                             'altAccDm': {'type': 'integer', 'minimum': 0, 'maximum': 1000000}}},
                    'ir': {'type': 'object',
                           'additionalProperties': False,
                           'required': ['active', 'hits'],
                           'properties': {'active': {'type': 'boolean'},
                                          'hits': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295}}},
                    'motion': {'type': 'object',
                               'additionalProperties': False,
                               'required': ['accelMg', 'gyroDpsE1', 'tempCE1'],
                               'properties': {'accelMg': {'type': 'array',
                                                          'minItems': 3,
                                                          'maxItems': 3,
                                                          'items': {'type': 'integer',
                                                                    'minimum': -32768,
                                                                    'maximum': 32767}},
                                              'gyroDpsE1': {'type': 'array',
                                                            'minItems': 3,
                                                            'maxItems': 3,
                                                            'items': {'type': 'integer',
                                                                      'minimum': -32768,
                                                                      'maximum': 32767}},
                                              'tempCE1': {'type': 'integer', 'minimum': -32768, 'maximum': 32767}}},
                    'adc': {'type': 'object',
                            'additionalProperties': False,
                            'required': ['channelsMv'],
                            'properties': {'channelsMv': {'type': 'array',
                                                          'minItems': 4,
                                                          'maxItems': 4,
                                                          'items': {'type': 'integer',
                                                                    'minimum': -32768,
                                                                    'maximum': 32767}}}}}},
    'record': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/record',
     'title': 'record',
     'description': "The record of one capture, live on up/record or late from the card's .JSN: the capture, what "
                    'detect found, the check of the picture, the latest sensor reading, and the guided journal '
                    'entry it belongs to, if any.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['capture'],
     'properties': {'capture': {'$ref': 'capture'},
                    'detections': {'$ref': 'detections'},
                    'quality': {'$ref': 'quality'},
                    'sensors': {'$ref': 'sensors'},
                    'entry': {'$ref': 'entry'}}},
    'recorder_answer': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/recorder_answer',
     'title': 'recorder_answer',
     'description': "The server's answer to recorder_ask (KEHOACH 10.7), with the op it answers: ADDED with the "
                    "person's code, EDITED, REMOVED, FULL when the board has eight people, NOT_FOUND when the code "
                    "is not one of the board's people, NO_OWNER when the board is linked to no account, REFUSED "
                    'when the ask breaks the rules or the person lacks a consent to be told apart; OPENED when the '
                    "person's enrolment is open and its part comes in sample_plan (KEHOACH 10.18); never a "
                    'sentence for a reader.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['op', 'state'],
     'properties': {'op': {'enum': ['ADD', 'EDIT', 'REMOVE', 'ENROL']},
                    'state': {'enum': ['ADDED',
                                       'EDITED',
                                       'REMOVED',
                                       'FULL',
                                       'NOT_FOUND',
                                       'NO_OWNER',
                                       'REFUSED',
                                       'OPENED']},
                    'code': {'type': 'string', 'pattern': '^spk_[0-9]{3,5}$', 'maxLength': 9}},
     'allOf': [{'if': {'properties': {'state': {'const': 'ADDED'}}, 'required': ['state']},
                'then': {'required': ['code']}}]},
    'recorder_ask': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/recorder_ask',
     'title': 'recorder_ask',
     'description': "The owner keeps a board's people on its own page, behind the settings password (KEHOACH "
                    '10.7): ADD a person with their name, a male or female voice, the region they speak with, '
                    'their birth year when given, and the consent they ticked; EDIT the person code names, the '
                    'same fields but the consent; REMOVE the person code names from the board; ENROL opens the '
                    'voice enrolment of the person code names (KEHOACH 10.18). The server answers with '
                    'recorder_answer.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['op'],
     'properties': {'op': {'enum': ['ADD', 'EDIT', 'REMOVE', 'ENROL']},
                    'code': {'type': 'string', 'pattern': '^spk_[0-9]{3,5}$', 'maxLength': 9},
                    'name': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                    'gender': {'enum': ['MALE', 'FEMALE']},
                    'region': {'enum': ['BAC', 'TRUNG', 'NAM']},
                    'birthYear': {'type': 'integer', 'minimum': 1900, 'maximum': 2100},
                    'consent': {'type': 'boolean'}},
     'allOf': [{'if': {'properties': {'op': {'const': 'ADD'}}, 'required': ['op']},
                'then': {'required': ['name', 'gender', 'region', 'consent']}},
               {'if': {'properties': {'op': {'const': 'EDIT'}}, 'required': ['op']},
                'then': {'required': ['code', 'name', 'gender', 'region']}},
               {'if': {'properties': {'op': {'const': 'REMOVE'}}, 'required': ['op']},
                'then': {'required': ['code']}},
               {'if': {'properties': {'op': {'const': 'ENROL'}}, 'required': ['op']},
                'then': {'required': ['code']}}]},
    'responses': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/responses',
     'title': 'responses',
     'description': 'Spoken replies by id; baked into LittleFS, not an MQTT payload.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['version', 'responses'],
     'properties': {'version': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                    'responses': {'type': 'array',
                                  'minItems': 1,
                                  'maxItems': 64,
                                  'items': {'type': 'object',
                                            'additionalProperties': False,
                                            'required': ['id', 'text'],
                                            'properties': {'id': {'type': 'string',
                                                                  'pattern': '^[a-z0-9_]{1,32}$',
                                                                  'maxLength': 32},
                                                           'text': {'type': 'string',
                                                                    'minLength': 1,
                                                                    'maxLength': 128}}}}}},
    'sample_plan': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/sample_plan',
     'title': 'sample_plan',
     'description': "The recording work of a board's own page (KEHOACH 10.7): what each person records when the "
                    "board has work, the board's people with their voice, region and birth year, with or without "
                    "work, and the next open slots of each one's session, item person indexing people. Retained; "
                    "version grows with every send; no work is no work; enrol is a person's voice enrolment when "
                    'one is open (KEHOACH 10.18).',
     'type': 'object',
     'additionalProperties': False,
     'required': ['version', 'seconds', 'people', 'items'],
     'properties': {'version': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'seconds': {'type': 'integer', 'minimum': 1, 'maximum': 30},
                    'work': {'type': 'object',
                             'additionalProperties': False,
                             'required': ['phrases', 'styles', 'takes'],
                             'properties': {'phrases': {'type': 'integer', 'minimum': 1, 'maximum': 10000},
                                            'styles': {'type': 'integer', 'minimum': 1, 'maximum': 7},
                                            'takes': {'type': 'integer', 'minimum': 1, 'maximum': 10},
                                            'near': {'description': 'Look-alikes of the wake word each person '
                                                                    'reads once, absent when none (KEHOACH 10.7).',
                                                     'type': 'integer',
                                                     'minimum': 1,
                                                     'maximum': 10000}}},
                    'people': {'type': 'array',
                               'maxItems': 8,
                               'items': {'type': 'object',
                                         'additionalProperties': False,
                                         'required': ['code', 'name'],
                                         'properties': {'code': {'type': 'string',
                                                                 'pattern': '^spk_[0-9]{3,5}$',
                                                                 'maxLength': 9},
                                                        'name': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                                                        'gender': {'enum': ['MALE', 'FEMALE']},
                                                        'region': {'enum': ['BAC', 'TRUNG', 'NAM']},
                                                        'birthYear': {'type': 'integer',
                                                                      'minimum': 1900,
                                                                      'maximum': 2100},
                                                        'voiceprint': {'type': 'boolean',
                                                                       'description': 'The server holds a '
                                                                                      'voiceprint of the person '
                                                                                      'for the extractor it runs '
                                                                                      '(KEHOACH 10.18).'}}}},
                    'items': {'type': 'array',
                              'maxItems': 48,
                              'items': {'type': 'object',
                                        'additionalProperties': False,
                                        'required': ['takeId', 'person', 'text', 'style', 'take', 'again'],
                                        'properties': {'takeId': {'type': 'string',
                                                                  'pattern': '^[A-Za-z0-9-]{1,36}$',
                                                                  'maxLength': 36},
                                                       'person': {'type': 'integer', 'minimum': 0, 'maximum': 7},
                                                       'text': {'type': 'string', 'minLength': 1, 'maxLength': 48},
                                                       'style': {'enum': ['NORMAL',
                                                                          'LOUD',
                                                                          'SOFT',
                                                                          'LOW_PITCH',
                                                                          'HIGH_PITCH',
                                                                          'FAR',
                                                                          'NEAR']},
                                                       'take': {'type': 'integer', 'minimum': 1, 'maximum': 10},
                                                       'again': {'type': 'boolean'},
                                                       'enrol': {'enum': ['COMMAND', 'PASSAGE'],
                                                                 'description': 'A slot of the enrolment: its '
                                                                                'part-th command, or its part-th '
                                                                                'passage of '
                                                                                'contracts/enrol/vi.json.'},
                                                       'part': {'type': 'integer', 'minimum': 1, 'maximum': 10},
                                                       'seconds': {'type': 'integer',
                                                                   'minimum': 1,
                                                                   'maximum': 30,
                                                                   'description': "This slot's longest take, in "
                                                                                  "place of the plan's "
                                                                                  'seconds.'}}}},
                    'enrol': {'description': 'The voice enrolment open on the board (KEHOACH 10.18): whose it is; '
                                             "its slots in items carry enrol and part, the passages' words come "
                                             'with the firmware from contracts/enrol/vi.json.',
                              'type': 'object',
                              'additionalProperties': False,
                              'required': ['person'],
                              'properties': {'person': {'type': 'integer', 'minimum': 0, 'maximum': 7}}}}},
    'sample_result': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/sample_result',
     'title': 'sample_result',
     'description': 'How the server judged one sample a board recorded for its work (KEHOACH 10.7, 10.8): a '
                    'verdict and a reason code, the words the checker heard cut to 48 characters; never a sentence '
                    'for a reader.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['takeId', 'verdict'],
     'properties': {'takeId': {'type': 'string', 'pattern': '^[A-Za-z0-9-]{1,36}$', 'maxLength': 36},
                    'verdict': {'enum': ['ACCEPTED', 'REJECTED', 'REVIEW', 'FAILED']},
                    'reason': {'type': 'string', 'pattern': '^[A-Z0-9_]{1,32}$', 'maxLength': 32},
                    'heard': {'type': 'string', 'maxLength': 48}}},
    'speaker_roster': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/speaker_roster',
     'title': 'speaker_roster',
     'description': 'Retained copy of the speakers a board holds: who has a voiceprint, and an enrolment under '
                    'way.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'version', 'check', 'speakers'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'version': {'type': 'integer', 'minimum': 0, 'maximum': 2147483647},
                    'check': {'type': 'boolean'},
                    'speakers': {'type': 'array',
                                 'minItems': 0,
                                 'maxItems': 8,
                                 'items': {'type': 'object',
                                           'additionalProperties': False,
                                           'required': ['id', 'name', 'enrolled'],
                                           'properties': {'id': {'type': 'string',
                                                                 'pattern': '^spk_[0-9]{3,5}$',
                                                                 'maxLength': 9},
                                                          'name': {'type': 'string',
                                                                   'minLength': 1,
                                                                   'maxLength': 31},
                                                          'enrolled': {'type': 'boolean'}}}},
                    'enrollingId': {'type': 'string', 'pattern': '^spk_[0-9]{3,5}$', 'maxLength': 9},
                    'enrolCount': {'type': 'integer', 'minimum': 0, 'maximum': 255}}},
    'speaker_set': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/speaker_set',
     'title': 'speaker_set',
     'description': "The people a board checks a command's voice against on the chip path, and whether it checks.",
     'type': 'object',
     'additionalProperties': False,
     'required': ['version', 'check', 'speakers'],
     'properties': {'version': {'type': 'integer', 'minimum': 1, 'maximum': 2147483647},
                    'check': {'type': 'boolean'},
                    'speakers': {'type': 'array',
                                 'minItems': 0,
                                 'maxItems': 8,
                                 'items': {'type': 'object',
                                           'additionalProperties': False,
                                           'required': ['id', 'name'],
                                           'properties': {'id': {'type': 'string',
                                                                 'pattern': '^spk_[0-9]{3,5}$',
                                                                 'maxLength': 9},
                                                          'name': {'type': 'string',
                                                                   'minLength': 1,
                                                                   'maxLength': 31}}}}}},
    'status': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/status',
     'title': 'status',
     'description': 'Retained online state of a board; the broker publishes the OFFLINE copy as its will; ip is '
                    "where the board's own page answers on its network (KEHOACH 10.7).",
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'state'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'state': {'enum': ['ONLINE', 'OFFLINE']},
                    'fw': {'type': 'string', 'pattern': '^[0-9A-Za-z._+-]{1,32}$', 'maxLength': 32},
                    'chip': {'type': 'string', 'pattern': '^esp32[a-z0-9]{0,8}$', 'maxLength': 13},
                    'board': {'type': 'string', 'pattern': '^[A-Z]$', 'maxLength': 1},
                    'project': {'type': 'string',
                                'pattern': '^[a-z][a-z0-9_]{1,23}$',
                                'maxLength': 24,
                                'description': 'The product line the firmware was built for, as APP_PROJECT_KEY '
                                               'names it (KEHOACH 10.6).'},
                    'features': {'type': 'array',
                                 'maxItems': 10,
                                 'items': {'type': 'string', 'pattern': '^[a-z][a-z0-9_]{1,11}$', 'maxLength': 12},
                                 'description': 'What the firmware can do: keys of contracts/features.yaml, built '
                                                'from its own Kconfig (KEHOACH 10.6).'},
                    'models': {'type': 'string', 'pattern': '^[0-9A-Za-z._+-]{1,32}$', 'maxLength': 32},
                    'vision': {'type': 'string', 'pattern': '^[0-9A-Za-z._+-]{1,32}$', 'maxLength': 32},
                    'ip': {'type': 'string', 'pattern': '^[0-9]{1,3}(\\.[0-9]{1,3}){3}$', 'maxLength': 15},
                    'lastOtaResult': {'enum': ['NONE',
                                               'OK',
                                               'NO_LINK',
                                               'FETCH_FAILED',
                                               'SIZE_MISMATCH',
                                               'SHA256_MISMATCH',
                                               'IMAGE_INVALID',
                                               'WRITE_FAILED',
                                               'ROLLED_BACK',
                                               'REFUSED']},
                    'otaProgressPct': {'type': 'integer',
                                       'minimum': 0,
                                       'maximum': 100,
                                       'description': 'Percent of the image the recovery app has written in its '
                                                      'current try (KEHOACH 7.6); only the recovery app sends '
                                                      'it.'}}},
    'telemetry': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/telemetry',
     'title': 'telemetry',
     'description': 'Front-end figures sampled every 100 ms and sent in batches of telemetry_samples.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'seq', 'state', 'samples'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'seq': {'type': 'integer', 'minimum': 0, 'maximum': 4294967295},
                    'state': {'enum': ['LISTEN', 'COMMAND', 'REPLY']},
                    'samples': {'type': 'array',
                                'minItems': 1,
                                'maxItems': 10,
                                'items': {'type': 'object',
                                          'additionalProperties': False,
                                          'required': ['doaDeg', 'doaConf', 'vad', 'levelDbfs', 'gainDb'],
                                          'properties': {'doaDeg': {'type': 'integer',
                                                                    'minimum': -1,
                                                                    'maximum': 180},
                                                         'doaConf': {'type': 'integer',
                                                                     'minimum': 0,
                                                                     'maximum': 255},
                                                         'vad': {'type': 'boolean'},
                                                         'levelDbfs': {'type': 'integer',
                                                                       'minimum': -128,
                                                                       'maximum': 0},
                                                         'gainDb': {'type': 'integer',
                                                                    'minimum': -40,
                                                                    'maximum': 40}}}}}},
    'transcript': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/transcript',
     'title': 'transcript',
     'description': "A recording's words timed to the millisecond, as subtitles: segments, and each word with the "
                    'segment it belongs to.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['text', 'source', 'model', 'segments', 'words'],
     'properties': {'text': {'type': 'string', 'maxLength': 8000},
                    'source': {'enum': ['ASR', 'PHRASE', 'PERSON']},
                    'model': {'type': 'string', 'pattern': '^[!-~]{1,128}$', 'maxLength': 128},
                    'segments': {'type': 'array',
                                 'maxItems': 256,
                                 'items': {'type': 'object',
                                           'additionalProperties': False,
                                           'required': ['startMs', 'endMs', 'text'],
                                           'properties': {'startMs': {'type': 'integer',
                                                                      'minimum': 0,
                                                                      'maximum': 4294967295},
                                                          'endMs': {'type': 'integer',
                                                                    'minimum': 0,
                                                                    'maximum': 4294967295},
                                                          'text': {'type': 'string', 'maxLength': 1024}}}},
                    'words': {'type': 'array',
                              'maxItems': 2048,
                              'items': {'type': 'object',
                                        'additionalProperties': False,
                                        'required': ['startMs', 'endMs', 'word', 'segment'],
                                        'properties': {'startMs': {'type': 'integer',
                                                                   'minimum': 0,
                                                                   'maximum': 4294967295},
                                                       'endMs': {'type': 'integer',
                                                                 'minimum': 0,
                                                                 'maximum': 4294967295},
                                                       'word': {'type': 'string',
                                                                'pattern': '^[^\\u0000-\\u001f]{1,64}$',
                                                                'maxLength': 64},
                                                       'segment': {'type': 'integer',
                                                                   'minimum': 0,
                                                                   'maximum': 255}}}}}},
    'web_action': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/web_action',
     'title': 'web_action',
     'description': "What the board's page asks over its WebSocket (KEHOACH 10.7): record one slot of the work or "
                    "stop the take that runs; add, edit or remove one of the board's people; open a person's voice "
                    'enrolment with the server (ENROL), start or cancel its part on the chip (ENROL_START, '
                    'ENROL_CANCEL); scan for Wi-Fi, join a network or forget a remembered one; ask for the claim '
                    'link; change one setting; and on an S31 board search for, link, unlink or forget a Bluetooth '
                    'headset. Once the board has a settings password, every op but RECORD and STOP carries the '
                    'token of web_session.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['op'],
     'properties': {'op': {'enum': ['RECORD',
                                    'STOP',
                                    'PERSON_ADD',
                                    'PERSON_EDIT',
                                    'PERSON_REMOVE',
                                    'SCAN',
                                    'JOIN',
                                    'FORGET',
                                    'CLAIM',
                                    'SET',
                                    'BT_SEARCH',
                                    'BT_PAIR',
                                    'BT_DISCONNECT',
                                    'BT_FORGET',
                                    'ENROL',
                                    'ENROL_START',
                                    'ENROL_CANCEL']},
                    'takeId': {'type': 'string', 'pattern': '^[A-Za-z0-9-]{1,36}$', 'maxLength': 36},
                    'token': {'type': 'string', 'pattern': '^[0-9a-f]{32}$', 'maxLength': 32},
                    'ssid': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                    'password': {'type': 'string', 'pattern': '^[ -~]{0,64}$', 'maxLength': 64},
                    'key': {'enum': ['VOLUME']},
                    'value': {'type': 'integer', 'minimum': 0, 'maximum': 100},
                    'address': {'type': 'string', 'pattern': '^([0-9a-f]{2}:){5}[0-9a-f]{2}$', 'maxLength': 17},
                    'code': {'type': 'string', 'pattern': '^spk_[0-9]{3,5}$', 'maxLength': 9},
                    'name': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                    'gender': {'enum': ['MALE', 'FEMALE']},
                    'region': {'enum': ['BAC', 'TRUNG', 'NAM']},
                    'birthYear': {'type': 'integer', 'minimum': 1900, 'maximum': 2100},
                    'consent': {'type': 'boolean'}},
     'allOf': [{'if': {'properties': {'op': {'const': 'RECORD'}}}, 'then': {'required': ['takeId']}},
               {'if': {'properties': {'op': {'const': 'PERSON_ADD'}}},
                'then': {'required': ['name', 'gender', 'region', 'consent']}},
               {'if': {'properties': {'op': {'const': 'PERSON_EDIT'}}},
                'then': {'required': ['code', 'name', 'gender', 'region']}},
               {'if': {'properties': {'op': {'const': 'PERSON_REMOVE'}}}, 'then': {'required': ['code']}},
               {'if': {'properties': {'op': {'const': 'JOIN'}}}, 'then': {'required': ['ssid']}},
               {'if': {'properties': {'op': {'const': 'FORGET'}}}, 'then': {'required': ['ssid']}},
               {'if': {'properties': {'op': {'const': 'SET'}}}, 'then': {'required': ['key', 'value']}},
               {'if': {'properties': {'op': {'const': 'BT_PAIR'}}}, 'then': {'required': ['address']}},
               {'if': {'properties': {'op': {'const': 'BT_FORGET'}}}, 'then': {'required': ['address']}},
               {'if': {'properties': {'op': {'const': 'BT_DISCONNECT'}}}, 'then': {'required': ['address']}},
               {'if': {'properties': {'op': {'const': 'ENROL'}}}, 'then': {'required': ['code']}},
               {'if': {'properties': {'op': {'const': 'ENROL_START'}}}, 'then': {'required': ['code']}}]},
    'web_error': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/web_error',
     'title': 'web_error',
     'description': 'Why the board refused what its page asked (KEHOACH 10.7): PIN_UNSET, PIN_WRONG, PIN_LOCKED, '
                    'TOKEN_EXPIRED, TAKE_UNKNOWN, VISION_BUSY, NOT_RECORDING, SAMPLE_FAIL, BOARD_BUSY, '
                    'SET_REFUSED, CLAIM_OFFLINE, PERSON_OFFLINE, NO_BLUETOOTH, and PAGE_TAKEN to a page whose '
                    'socket another page took, which then stays away until asked back; the page turns the code '
                    'into words.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['code'],
     'properties': {'code': {'type': 'string', 'pattern': '^[A-Z0-9_]{1,32}$', 'maxLength': 32}}},
    'web_login': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/web_login',
     'title': 'web_login',
     'description': "The board's page asks the board for a session with the PIN the web set (KEHOACH 10.7): POST "
                    '/api/login.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['pin'],
     'properties': {'pin': {'type': 'string', 'pattern': '^[0-9]{6}$', 'maxLength': 6}}},
    'web_session': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/web_session',
     'title': 'web_session',
     'description': "The board's answer to a right PIN (KEHOACH 10.7): the token GET /api/ws takes, and how long "
                    'it lives unused.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['token', 'expiresInS'],
     'properties': {'token': {'type': 'string', 'pattern': '^[0-9a-f]{32}$', 'maxLength': 32},
                    'expiresInS': {'type': 'integer', 'minimum': 1, 'maximum': 86400}}},
    'web_state': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/web_state',
     'title': 'web_state',
     'description': 'What the board pushes to its page over the WebSocket whenever one part changes and every 5 s '
                    '(KEHOACH 10.7): which board it is, whether it has a session with the server and a settings '
                    "password, the work as sample_plan holds it, the take that runs, the last take's fate on the "
                    'board, the newest results as sample_result holds them, its Wi-Fi with the networks it '
                    'remembers and the details of the one it holds, the networks it last heard, the claim link it '
                    "was given, how the last change to the board's people went, its volume with its floor, its "
                    'firmware version, and on an S31 board its Bluetooth headsets.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'online', 'pinSet', 'results', 'wifi', 'settings', 'status'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'online': {'type': 'boolean'},
                    'plan': {'$ref': 'sample_plan'},
                    'recording': {'type': 'object',
                                  'additionalProperties': False,
                                  'required': ['takeId', 'elapsedMs', 'seconds'],
                                  'properties': {'takeId': {'type': 'string',
                                                            'pattern': '^[A-Za-z0-9-]{1,36}$',
                                                            'maxLength': 36},
                                                 'elapsedMs': {'type': 'integer',
                                                               'minimum': 0,
                                                               'maximum': 4294967295},
                                                 'seconds': {'type': 'integer', 'minimum': 1, 'maximum': 30}}},
                    'done': {'type': 'object',
                             'additionalProperties': False,
                             'required': ['takeId', 'saved', 'sent'],
                             'properties': {'takeId': {'type': 'string',
                                                       'pattern': '^[A-Za-z0-9-]{1,36}$',
                                                       'maxLength': 36},
                                            'saved': {'type': 'boolean'},
                                            'sent': {'type': 'boolean'},
                                            'code': {'type': 'string',
                                                     'pattern': '^[A-Z0-9_]{1,32}$',
                                                     'maxLength': 32}}},
                    'results': {'type': 'array', 'maxItems': 8, 'items': {'$ref': 'sample_result'}},
                    'pinSet': {'type': 'boolean'},
                    'wifi': {'type': 'object',
                             'additionalProperties': False,
                             'required': ['ssid', 'joined', 'ap', 'scanning'],
                             'properties': {'ssid': {'type': 'string', 'maxLength': 32},
                                            'joined': {'type': 'boolean'},
                                            'ip': {'type': 'string', 'pattern': '^[0-9.]{7,15}$', 'maxLength': 15},
                                            'rssiDbm': {'type': 'integer', 'minimum': -128, 'maximum': 0},
                                            'ap': {'type': 'boolean'},
                                            'apSsid': {'type': 'string',
                                                       'pattern': '^[A-Za-z0-9-]{1,32}$',
                                                       'maxLength': 32},
                                            'apOffInS': {'type': 'integer', 'minimum': 0, 'maximum': 3600},
                                            'scanning': {'type': 'boolean'},
                                            'trying': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                                            'failed': {'enum': ['WRONG_PASSWORD', 'NO_NETWORK', 'TIMEOUT']},
                                            'known': {'type': 'array',
                                                      'maxItems': 5,
                                                      'items': {'type': 'object',
                                                                'additionalProperties': False,
                                                                'required': ['ssid', 'secure'],
                                                                'properties': {'ssid': {'type': 'string',
                                                                                        'minLength': 1,
                                                                                        'maxLength': 32},
                                                                               'secure': {'type': 'boolean'}}}},
                                            'info': {'type': 'object',
                                                     'additionalProperties': False,
                                                     'required': ['netmask',
                                                                  'gateway',
                                                                  'channel',
                                                                  'bssid',
                                                                  'security'],
                                                     'properties': {'netmask': {'type': 'string',
                                                                                'pattern': '^[0-9.]{7,15}$',
                                                                                'maxLength': 15},
                                                                    'gateway': {'type': 'string',
                                                                                'pattern': '^[0-9.]{7,15}$',
                                                                                'maxLength': 15},
                                                                    'dns': {'type': 'string',
                                                                            'pattern': '^[0-9.]{7,15}$',
                                                                            'maxLength': 15},
                                                                    'channel': {'type': 'integer',
                                                                                'minimum': 1,
                                                                                'maximum': 14},
                                                                    'bssid': {'type': 'string',
                                                                              'pattern': '^([0-9a-f]{2}:){5}[0-9a-f]{2}$',
                                                                              'maxLength': 17},
                                                                    'security': {'enum': ['OPEN',
                                                                                          'WEP',
                                                                                          'WPA',
                                                                                          'WPA2',
                                                                                          'WPA3',
                                                                                          'WPA2_WPA3',
                                                                                          'OTHER']}}}}},
                    'networks': {'type': 'array',
                                 'maxItems': 16,
                                 'items': {'type': 'object',
                                           'additionalProperties': False,
                                           'required': ['ssid', 'rssiDbm', 'secure'],
                                           'properties': {'ssid': {'type': 'string',
                                                                   'minLength': 1,
                                                                   'maxLength': 32},
                                                          'rssiDbm': {'type': 'integer',
                                                                      'minimum': -128,
                                                                      'maximum': 0},
                                                          'secure': {'type': 'boolean'}}}},
                    'claim': {'type': 'object',
                              'additionalProperties': False,
                              'required': ['state'],
                              'properties': {'state': {'enum': ['ASKING', 'OFFERED', 'OWNED', 'FAILED']},
                                             'url': {'type': 'string', 'minLength': 1, 'maxLength': 255},
                                             'expiresInS': {'type': 'integer', 'minimum': 0, 'maximum': 604800}}},
                    'person': {'type': 'object',
                               'additionalProperties': False,
                               'required': ['op', 'state'],
                               'properties': {'op': {'enum': ['ADD', 'EDIT', 'REMOVE', 'ENROL']},
                                              'state': {'enum': ['ASKING',
                                                                 'ADDED',
                                                                 'EDITED',
                                                                 'REMOVED',
                                                                 'FULL',
                                                                 'NOT_FOUND',
                                                                 'NO_OWNER',
                                                                 'REFUSED',
                                                                 'FAILED',
                                                                 'OPENED']},
                                              'code': {'type': 'string',
                                                       'pattern': '^spk_[0-9]{3,5}$',
                                                       'maxLength': 9}}},
                    'settings': {'type': 'object',
                                 'additionalProperties': False,
                                 'required': ['volume', 'volumeMin'],
                                 'properties': {'volume': {'type': 'integer', 'minimum': 0, 'maximum': 100},
                                                'volumeMin': {'type': 'integer', 'minimum': 0, 'maximum': 100}}},
                    'status': {'type': 'object',
                               'additionalProperties': False,
                               'required': ['fw'],
                               'properties': {'fw': {'type': 'string', 'maxLength': 32}}},
                    'headset': {'type': 'object',
                                'additionalProperties': False,
                                'required': ['searching', 'devices'],
                                'properties': {'searching': {'type': 'boolean'},
                                               'devices': {'type': 'array',
                                                           'maxItems': 8,
                                                           'items': {'type': 'object',
                                                                     'additionalProperties': False,
                                                                     'required': ['address',
                                                                                  'name',
                                                                                  'paired',
                                                                                  'connected',
                                                                                  'connecting',
                                                                                  'failed'],
                                                                     'properties': {'address': {'type': 'string',
                                                                                                'pattern': '^([0-9a-f]{2}:){5}[0-9a-f]{2}$',
                                                                                                'maxLength': 17},
                                                                                    'name': {'type': 'string',
                                                                                             'maxLength': 32},
                                                                                    'paired': {'type': 'boolean'},
                                                                                    'connected': {'type': 'boolean'},
                                                                                    'connecting': {'type': 'boolean',
                                                                                                   'description': 'A '
                                                                                                                  'link '
                                                                                                                  'the '
                                                                                                                  'person '
                                                                                                                  'asked '
                                                                                                                  'for '
                                                                                                                  'is '
                                                                                                                  'under '
                                                                                                                  'way '
                                                                                                                  '(ADR-1006 '
                                                                                                                  'of '
                                                                                                                  'esp-sr-s31).'},
                                                                                    'failed': {'type': 'boolean',
                                                                                               'description': 'The '
                                                                                                              'last '
                                                                                                              'link '
                                                                                                              'the '
                                                                                                              'person '
                                                                                                              'asked '
                                                                                                              'for '
                                                                                                              'did '
                                                                                                              'not '
                                                                                                              'come, '
                                                                                                              'until '
                                                                                                              'the '
                                                                                                              'next '
                                                                                                              'try.'},
                                                                                    'batteryPercent': {'type': 'integer',
                                                                                                       'minimum': 10,
                                                                                                       'maximum': 100,
                                                                                                       'description': 'The '
                                                                                                                      "headset's "
                                                                                                                      'battery '
                                                                                                                      'as '
                                                                                                                      'it '
                                                                                                                      'reports '
                                                                                                                      'it, '
                                                                                                                      'in '
                                                                                                                      'tens; '
                                                                                                                      'absent '
                                                                                                                      'when '
                                                                                                                      'it '
                                                                                                                      'reports '
                                                                                                                      'none.'}}}}}},
                    'enrol': {'description': 'Voice enrolment on the chip (KEHOACH 10.18): whether the board '
                                             'checks voices, who has a chip voiceprint, and the enrolment running '
                                             'or just over.',
                              'type': 'object',
                              'additionalProperties': False,
                              'required': ['checks', 'records', 'enrolled'],
                              'properties': {'checks': {'type': 'boolean',
                                                        'description': 'The board carries the speaker net, so it '
                                                                       'enrols and checks voices.'},
                                             'records': {'type': 'boolean',
                                                         'description': 'The board records takes, so the server '
                                                                        "gets the enrolment's audio (KEHOACH "
                                                                        '10.18).'},
                                             'enrolled': {'type': 'array',
                                                          'maxItems': 8,
                                                          'items': {'type': 'string',
                                                                    'pattern': '^spk_[0-9]{3,5}$',
                                                                    'maxLength': 9}},
                                             'code': {'type': 'string',
                                                      'pattern': '^spk_[0-9]{3,5}$',
                                                      'maxLength': 9},
                                             'count': {'type': 'integer', 'minimum': 0, 'maximum': 255},
                                             'need': {'type': 'integer', 'minimum': 1, 'maximum': 255},
                                             'state': {'enum': ['LISTENING', 'DONE', 'ENDED']}}}}},
    'wifi_state': {'$schema': 'https://json-schema.org/draft/2020-12/schema',
     '$id': 'sr/wifi_state',
     'title': 'wifi_state',
     'description': "A board's Wi-Fi as it reports it on up/wifi when it connects, when its network changes, after "
                    'each scan and after each Wi-Fi order from afar (KEHOACH 10.6): the network it holds with its '
                    'details, the networks it remembers and last heard, and how the last order from afar ended. '
                    'NO_SERVER: the network gave an address but no way to the broker, so the board went back to '
                    'the one it had; REFUSED: forgetting the network in use.',
     'type': 'object',
     'additionalProperties': False,
     'required': ['deviceId', 'joined', 'scanning', 'known', 'networks'],
     'properties': {'deviceId': {'type': 'string', 'pattern': '^[A-Za-z0-9_-]{4,32}$', 'maxLength': 32},
                    'joined': {'type': 'boolean'},
                    'ssid': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                    'ip': {'type': 'string', 'pattern': '^[0-9.]{7,15}$', 'maxLength': 15},
                    'rssiDbm': {'type': 'integer', 'minimum': -128, 'maximum': 0},
                    'info': {'type': 'object',
                             'additionalProperties': False,
                             'required': ['netmask', 'gateway', 'channel', 'bssid', 'security'],
                             'properties': {'netmask': {'type': 'string',
                                                        'pattern': '^[0-9.]{7,15}$',
                                                        'maxLength': 15},
                                            'gateway': {'type': 'string',
                                                        'pattern': '^[0-9.]{7,15}$',
                                                        'maxLength': 15},
                                            'dns': {'type': 'string', 'pattern': '^[0-9.]{7,15}$', 'maxLength': 15},
                                            'channel': {'type': 'integer', 'minimum': 1, 'maximum': 14},
                                            'bssid': {'type': 'string',
                                                      'pattern': '^([0-9a-f]{2}:){5}[0-9a-f]{2}$',
                                                      'maxLength': 17},
                                            'security': {'enum': ['OPEN',
                                                                  'WEP',
                                                                  'WPA',
                                                                  'WPA2',
                                                                  'WPA3',
                                                                  'WPA2_WPA3',
                                                                  'OTHER']}}},
                    'known': {'type': 'array',
                              'maxItems': 5,
                              'items': {'type': 'object',
                                        'additionalProperties': False,
                                        'required': ['ssid', 'secure'],
                                        'properties': {'ssid': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                                                       'secure': {'type': 'boolean'}}}},
                    'networks': {'type': 'array',
                                 'maxItems': 16,
                                 'items': {'type': 'object',
                                           'additionalProperties': False,
                                           'required': ['ssid', 'rssiDbm', 'secure'],
                                           'properties': {'ssid': {'type': 'string',
                                                                   'minLength': 1,
                                                                   'maxLength': 32},
                                                          'rssiDbm': {'type': 'integer',
                                                                      'minimum': -128,
                                                                      'maximum': 0},
                                                          'secure': {'type': 'boolean'}}}},
                    'scanning': {'type': 'boolean'},
                    'last': {'type': 'object',
                             'additionalProperties': False,
                             'required': ['op', 'ssid', 'result'],
                             'properties': {'op': {'enum': ['JOIN', 'FORGET']},
                                            'ssid': {'type': 'string', 'minLength': 1, 'maxLength': 32},
                                            'result': {'enum': ['OK',
                                                                'WRONG_PASSWORD',
                                                                'NO_NETWORK',
                                                                'TIMEOUT',
                                                                'NO_SERVER',
                                                                'REFUSED',
                                                                'BUSY']}}}}},
}
