// builds: dynamic shared:bad shared:good shared:needed shared:through shared:many needs:needed needs:through
// What the libraries of a program must get right when one fails to load, when threads add to the record at once, and
// when a library is needed by the program itself. One subcommand for each case.

#if defined(LIB_bad)

extern int not_there_data;
static int plus_one(int x) { return x + 1; }
int (*volatile kept)(int) = plus_one;
int bad_fn(int x) { return kept(x) + not_there_data; }

#elif defined(LIB_good)

int good_fn(int x) { return x * 2; }

#elif defined(LIB_needed)

int needed_fn(int x) { return x + 41; }

#elif defined(LIB_through)

#include <wasix/context.h>
void through(void) { wasix_context_switch(wasix_context_main); }

#elif defined(LIB_many)

int g000(int x) { return x + 0; }
int g001(int x) { return x + 1; }
int g002(int x) { return x + 2; }
int g003(int x) { return x + 3; }
int g004(int x) { return x + 4; }
int g005(int x) { return x + 5; }
int g006(int x) { return x + 6; }
int g007(int x) { return x + 7; }
int g008(int x) { return x + 8; }
int g009(int x) { return x + 9; }
int g010(int x) { return x + 10; }
int g011(int x) { return x + 11; }
int g012(int x) { return x + 12; }
int g013(int x) { return x + 13; }
int g014(int x) { return x + 14; }
int g015(int x) { return x + 15; }
int g016(int x) { return x + 16; }
int g017(int x) { return x + 17; }
int g018(int x) { return x + 18; }
int g019(int x) { return x + 19; }
int g020(int x) { return x + 20; }
int g021(int x) { return x + 21; }
int g022(int x) { return x + 22; }
int g023(int x) { return x + 23; }
int g024(int x) { return x + 24; }
int g025(int x) { return x + 25; }
int g026(int x) { return x + 26; }
int g027(int x) { return x + 27; }
int g028(int x) { return x + 28; }
int g029(int x) { return x + 29; }
int g030(int x) { return x + 30; }
int g031(int x) { return x + 31; }
int g032(int x) { return x + 32; }
int g033(int x) { return x + 33; }
int g034(int x) { return x + 34; }
int g035(int x) { return x + 35; }
int g036(int x) { return x + 36; }
int g037(int x) { return x + 37; }
int g038(int x) { return x + 38; }
int g039(int x) { return x + 39; }
int g040(int x) { return x + 40; }
int g041(int x) { return x + 41; }
int g042(int x) { return x + 42; }
int g043(int x) { return x + 43; }
int g044(int x) { return x + 44; }
int g045(int x) { return x + 45; }
int g046(int x) { return x + 46; }
int g047(int x) { return x + 47; }
int g048(int x) { return x + 48; }
int g049(int x) { return x + 49; }
int g050(int x) { return x + 50; }
int g051(int x) { return x + 51; }
int g052(int x) { return x + 52; }
int g053(int x) { return x + 53; }
int g054(int x) { return x + 54; }
int g055(int x) { return x + 55; }
int g056(int x) { return x + 56; }
int g057(int x) { return x + 57; }
int g058(int x) { return x + 58; }
int g059(int x) { return x + 59; }
int g060(int x) { return x + 60; }
int g061(int x) { return x + 61; }
int g062(int x) { return x + 62; }
int g063(int x) { return x + 63; }
int g064(int x) { return x + 64; }
int g065(int x) { return x + 65; }
int g066(int x) { return x + 66; }
int g067(int x) { return x + 67; }
int g068(int x) { return x + 68; }
int g069(int x) { return x + 69; }
int g070(int x) { return x + 70; }
int g071(int x) { return x + 71; }
int g072(int x) { return x + 72; }
int g073(int x) { return x + 73; }
int g074(int x) { return x + 74; }
int g075(int x) { return x + 75; }
int g076(int x) { return x + 76; }
int g077(int x) { return x + 77; }
int g078(int x) { return x + 78; }
int g079(int x) { return x + 79; }
int g080(int x) { return x + 80; }
int g081(int x) { return x + 81; }
int g082(int x) { return x + 82; }
int g083(int x) { return x + 83; }
int g084(int x) { return x + 84; }
int g085(int x) { return x + 85; }
int g086(int x) { return x + 86; }
int g087(int x) { return x + 87; }
int g088(int x) { return x + 88; }
int g089(int x) { return x + 89; }
int g090(int x) { return x + 90; }
int g091(int x) { return x + 91; }
int g092(int x) { return x + 92; }
int g093(int x) { return x + 93; }
int g094(int x) { return x + 94; }
int g095(int x) { return x + 95; }
int g096(int x) { return x + 96; }
int g097(int x) { return x + 97; }
int g098(int x) { return x + 98; }
int g099(int x) { return x + 99; }
int g100(int x) { return x + 100; }
int g101(int x) { return x + 101; }
int g102(int x) { return x + 102; }
int g103(int x) { return x + 103; }
int g104(int x) { return x + 104; }
int g105(int x) { return x + 105; }
int g106(int x) { return x + 106; }
int g107(int x) { return x + 107; }
int g108(int x) { return x + 108; }
int g109(int x) { return x + 109; }
int g110(int x) { return x + 110; }
int g111(int x) { return x + 111; }
int g112(int x) { return x + 112; }
int g113(int x) { return x + 113; }
int g114(int x) { return x + 114; }
int g115(int x) { return x + 115; }
int g116(int x) { return x + 116; }
int g117(int x) { return x + 117; }
int g118(int x) { return x + 118; }
int g119(int x) { return x + 119; }
int g120(int x) { return x + 120; }
int g121(int x) { return x + 121; }
int g122(int x) { return x + 122; }
int g123(int x) { return x + 123; }
int g124(int x) { return x + 124; }
int g125(int x) { return x + 125; }
int g126(int x) { return x + 126; }
int g127(int x) { return x + 127; }
int g128(int x) { return x + 128; }
int g129(int x) { return x + 129; }
int g130(int x) { return x + 130; }
int g131(int x) { return x + 131; }
int g132(int x) { return x + 132; }
int g133(int x) { return x + 133; }
int g134(int x) { return x + 134; }
int g135(int x) { return x + 135; }
int g136(int x) { return x + 136; }
int g137(int x) { return x + 137; }
int g138(int x) { return x + 138; }
int g139(int x) { return x + 139; }
int g140(int x) { return x + 140; }
int g141(int x) { return x + 141; }
int g142(int x) { return x + 142; }
int g143(int x) { return x + 143; }
int g144(int x) { return x + 144; }
int g145(int x) { return x + 145; }
int g146(int x) { return x + 146; }
int g147(int x) { return x + 147; }
int g148(int x) { return x + 148; }
int g149(int x) { return x + 149; }
int g150(int x) { return x + 150; }
int g151(int x) { return x + 151; }
int g152(int x) { return x + 152; }
int g153(int x) { return x + 153; }
int g154(int x) { return x + 154; }
int g155(int x) { return x + 155; }
int g156(int x) { return x + 156; }
int g157(int x) { return x + 157; }
int g158(int x) { return x + 158; }
int g159(int x) { return x + 159; }
int g160(int x) { return x + 160; }
int g161(int x) { return x + 161; }
int g162(int x) { return x + 162; }
int g163(int x) { return x + 163; }
int g164(int x) { return x + 164; }
int g165(int x) { return x + 165; }
int g166(int x) { return x + 166; }
int g167(int x) { return x + 167; }
int g168(int x) { return x + 168; }
int g169(int x) { return x + 169; }
int g170(int x) { return x + 170; }
int g171(int x) { return x + 171; }
int g172(int x) { return x + 172; }
int g173(int x) { return x + 173; }
int g174(int x) { return x + 174; }
int g175(int x) { return x + 175; }
int g176(int x) { return x + 176; }
int g177(int x) { return x + 177; }
int g178(int x) { return x + 178; }
int g179(int x) { return x + 179; }
int g180(int x) { return x + 180; }
int g181(int x) { return x + 181; }
int g182(int x) { return x + 182; }
int g183(int x) { return x + 183; }
int g184(int x) { return x + 184; }
int g185(int x) { return x + 185; }
int g186(int x) { return x + 186; }
int g187(int x) { return x + 187; }
int g188(int x) { return x + 188; }
int g189(int x) { return x + 189; }
int g190(int x) { return x + 190; }
int g191(int x) { return x + 191; }
int g192(int x) { return x + 192; }
int g193(int x) { return x + 193; }
int g194(int x) { return x + 194; }
int g195(int x) { return x + 195; }
int g196(int x) { return x + 196; }
int g197(int x) { return x + 197; }
int g198(int x) { return x + 198; }
int g199(int x) { return x + 199; }
int g200(int x) { return x + 200; }
int g201(int x) { return x + 201; }
int g202(int x) { return x + 202; }
int g203(int x) { return x + 203; }
int g204(int x) { return x + 204; }
int g205(int x) { return x + 205; }
int g206(int x) { return x + 206; }
int g207(int x) { return x + 207; }
int g208(int x) { return x + 208; }
int g209(int x) { return x + 209; }
int g210(int x) { return x + 210; }
int g211(int x) { return x + 211; }
int g212(int x) { return x + 212; }
int g213(int x) { return x + 213; }
int g214(int x) { return x + 214; }
int g215(int x) { return x + 215; }
int g216(int x) { return x + 216; }
int g217(int x) { return x + 217; }
int g218(int x) { return x + 218; }
int g219(int x) { return x + 219; }
int g220(int x) { return x + 220; }
int g221(int x) { return x + 221; }
int g222(int x) { return x + 222; }
int g223(int x) { return x + 223; }
int g224(int x) { return x + 224; }
int g225(int x) { return x + 225; }
int g226(int x) { return x + 226; }
int g227(int x) { return x + 227; }
int g228(int x) { return x + 228; }
int g229(int x) { return x + 229; }
int g230(int x) { return x + 230; }
int g231(int x) { return x + 231; }
int g232(int x) { return x + 232; }
int g233(int x) { return x + 233; }
int g234(int x) { return x + 234; }
int g235(int x) { return x + 235; }
int g236(int x) { return x + 236; }
int g237(int x) { return x + 237; }
int g238(int x) { return x + 238; }
int g239(int x) { return x + 239; }
int g240(int x) { return x + 240; }
int g241(int x) { return x + 241; }
int g242(int x) { return x + 242; }
int g243(int x) { return x + 243; }
int g244(int x) { return x + 244; }
int g245(int x) { return x + 245; }
int g246(int x) { return x + 246; }
int g247(int x) { return x + 247; }
int g248(int x) { return x + 248; }
int g249(int x) { return x + 249; }
int g250(int x) { return x + 250; }
int g251(int x) { return x + 251; }
int g252(int x) { return x + 252; }
int g253(int x) { return x + 253; }
int g254(int x) { return x + 254; }
int g255(int x) { return x + 255; }
int g256(int x) { return x + 256; }
int g257(int x) { return x + 257; }
int g258(int x) { return x + 258; }
int g259(int x) { return x + 259; }
int g260(int x) { return x + 260; }
int g261(int x) { return x + 261; }
int g262(int x) { return x + 262; }
int g263(int x) { return x + 263; }
int g264(int x) { return x + 264; }
int g265(int x) { return x + 265; }
int g266(int x) { return x + 266; }
int g267(int x) { return x + 267; }
int g268(int x) { return x + 268; }
int g269(int x) { return x + 269; }
int g270(int x) { return x + 270; }
int g271(int x) { return x + 271; }
int g272(int x) { return x + 272; }
int g273(int x) { return x + 273; }
int g274(int x) { return x + 274; }
int g275(int x) { return x + 275; }
int g276(int x) { return x + 276; }
int g277(int x) { return x + 277; }
int g278(int x) { return x + 278; }
int g279(int x) { return x + 279; }
int g280(int x) { return x + 280; }
int g281(int x) { return x + 281; }
int g282(int x) { return x + 282; }
int g283(int x) { return x + 283; }
int g284(int x) { return x + 284; }
int g285(int x) { return x + 285; }
int g286(int x) { return x + 286; }
int g287(int x) { return x + 287; }
int g288(int x) { return x + 288; }
int g289(int x) { return x + 289; }
int g290(int x) { return x + 290; }
int g291(int x) { return x + 291; }
int g292(int x) { return x + 292; }
int g293(int x) { return x + 293; }
int g294(int x) { return x + 294; }
int g295(int x) { return x + 295; }
int g296(int x) { return x + 296; }
int g297(int x) { return x + 297; }
int g298(int x) { return x + 298; }
int g299(int x) { return x + 299; }

#else

#include <dlfcn.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#if defined(NEEDS_needed)
int needed_fn(int);
#endif
#if defined(NEEDS_through)
#include <wasix/context.h>
void through(void);
static void crosses(void) {
  puts("in");
  through();
  puts("back in");
  through();
}
#endif

typedef int (*fn)(int);
static _Atomic(fn) shared;
static atomic_int stage, done;
static void *calls(void *unused) {
  while (atomic_load(&stage) == 0) sched_yield();
  printf("thread: %d\n", atomic_load(&shared)(5));
  return NULL;
}

static fn names[300];
static atomic_int count, wrong;
static void *user(void *unused) {
  int seen = 0;
  while (seen < 300) {
    int upTo = atomic_load(&count);
    for (; seen < upTo; seen++) {
      if (names[seen](1) != seen + 1) atomic_fetch_add(&wrong, 1);
    }
    sched_yield();
  }
  return NULL;
}

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e3 + t.tv_nsec / 1e6;
}
static void *polls(void *unused) {
  double start = now();
  atomic_store(&stage, 1);
  while (atomic_load(&done) == 0 && now() - start < 5000) {
  }
  return NULL;
}

int main(int argc, char **argv) {
  const char *what = argc > 1 ? argv[1] : "";
  setvbuf(stdout, NULL, _IONBF, 0);
#if defined(NEEDS_needed)
  printf("needed %d\n", needed_fn(1));
  return 0;
#elif defined(NEEDS_through)
  wasix_context_id_t other;
  wasix_context_create(&other, crosses);
  for (int i = 0; i < 2; i++) printf("main %d\n", wasix_context_switch(other));
  return 0;
#else
  if (strcmp(what, "bad") == 0) {
    pthread_t thread;
    pthread_create(&thread, NULL, calls, NULL);
    if (dlopen("/bad.so", RTLD_NOW) != NULL) return 1;
    printf("bad: %s\n", dlerror() != NULL ? "failed" : "?");
    void *good = dlopen("/good.so", RTLD_NOW);
    if (good == NULL) return puts(dlerror()), 1;
    fn f = (fn)dlsym(good, "good_fn");
    printf("main: %d\n", f(5));
    atomic_store(&shared, f);
    atomic_store(&stage, 1);
    pthread_join(thread, NULL);
    return 0;
  }
  if (strcmp(what, "names") == 0) {
    void *many = dlopen("/many.so", RTLD_NOW);
    if (many == NULL) return puts(dlerror()), 1;
    pthread_t threads[4];
    for (int i = 0; i < 4; i++) pthread_create(&threads[i], NULL, user, NULL);
    for (int i = 0; i < 300; i++) {
      char name[8];
      snprintf(name, sizeof name, "g%03d", i);
      names[i] = (fn)dlsym(many, name);
      if (names[i] == NULL) return puts(dlerror()), 1;
      atomic_store(&count, i + 1);
    }
    for (int i = 0; i < 4; i++) pthread_join(threads[i], NULL);
    printf("wrong %d\n", atomic_load(&wrong));
    return 0;
  }
  if (strcmp(what, "polling") == 0) {
    pthread_t thread;
    pthread_create(&thread, NULL, polls, NULL);
    while (atomic_load(&stage) == 0) sched_yield();
    double start = now();
    void *good = dlopen("/good.so", RTLD_NOW);
    printf("opened %d, soon %d\n", good != NULL, now() - start < 2000);
    atomic_store(&done, 1);
    pthread_join(thread, NULL);
    return 0;
  }
  return 2;
#endif
}

#endif
