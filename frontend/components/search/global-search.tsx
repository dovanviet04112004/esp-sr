"use client";

import { Button, CommandPalette } from "@cloudflare/kumo";
import type { Icon as IconType } from "@phosphor-icons/react";
import {
  ArrowRightIcon,
  CpuIcon,
  FlaskIcon,
  ImagesIcon,
  ListBulletsIcon,
  MagnifyingGlassIcon,
  TerminalWindowIcon,
  UserIcon,
} from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";

import { useClassesMatching, useClassName } from "@/components/captures/shared";
import { useModelName } from "@/components/jobs/progress";
import { useRouter } from "@/i18n/navigation";
import { api } from "@/lib/api";
import { fold } from "@/lib/format";
import { entriesFor, type Role } from "@/lib/nav";
import { useReach } from "@/lib/socket";

const KINDS = ["board", "commandSet", "account", "job", "trainingRun", "capture"] as const;

type HitKind = (typeof KINDS)[number];

interface Hit {
  kind: HitKind;
  id: string;
  title: string;
  detail: string;
  href: string;
  at?: string;
  chain?: { chain: string; step: number; steps: number };
  capture?: { mode: "PHOTO" | "JOURNAL"; labels: string[] };
}

interface Reply {
  hits: Hit[];
  more: { kind: HitKind; href: string }[];
}

interface Found {
  id: string;
  title: string;
  detail: string | null;
  href: string;
  icon: IconType;
  more?: boolean;
}

interface Pile {
  id: string;
  label: string;
  items: Found[];
}

const FACE: Record<HitKind, IconType> = {
  board: CpuIcon,
  commandSet: ListBulletsIcon,
  account: UserIcon,
  job: TerminalWindowIcon,
  trainingRun: FlaskIcon,
  capture: ImagesIcon,
};

// Literal keys, not a built string: a missing translation has to break the build (CLAUDE.md 3.1).
const KIND_KEY = {
  board: "kindBoard",
  commandSet: "kindCommandSet",
  account: "kindAccount",
  job: "kindJob",
  trainingRun: "kindTrainingRun",
  capture: "kindCapture",
} as const;

// A slash belongs to whatever is being typed into, not to the search box.
const TYPED_IN = new Set(["INPUT", "TEXTAREA", "SELECT"]);
const kDebounceMs = 200;
const kMinLength = 2;
// The api refuses a longer term (SearchQueryDto).
const kMaxLength = 64;

/** The field-shaped button the top bar shows. */
export function SearchTrigger({ onOpen }: { onOpen?: () => void }) {
  const t = useTranslations("search");
  return (
    <Button
      variant="secondary"
      icon={MagnifyingGlassIcon}
      onClick={onOpen}
      className="w-full justify-start font-normal text-kumo-subtle"
    >
      <span className="min-w-0 flex-1 truncate text-start">{t("placeholder")}</span>
      <kbd className="hidden rounded border border-kumo-hairline bg-kumo-base px-1.5 text-xs md:inline">/</kbd>
    </Button>
  );
}

/** Cloudflare's quick search: the pages this role can open, then the records GET /api/search finds (KEHOACH 10.12). */
export function GlobalSearch({ role }: { role: Role }) {
  const t = useTranslations("search");
  const nav = useTranslations("nav");
  const reach = useReach();
  const jobs = useTranslations("jobs");
  const format = useFormatter();
  const modelName = useModelName();
  const captures = useTranslations("captures");
  const nameOf = useClassName();
  const matching = useClassesMatching();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [term, setTerm] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setTerm(typed.trim().slice(0, kMaxLength)), kDebounceMs);
    return () => clearTimeout(timer);
  }, [typed]);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      const held = document.activeElement as HTMLElement | null;
      const typing = held !== null && (TYPED_IN.has(held.tagName) || held.isContentEditable);
      const chord = event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey);
      if (chord || (event.key === "/" && !typing)) {
        event.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const wanted = typed.trim().slice(0, kMaxLength);
  const found = useQuery({
    queryKey: ["search", term],
    enabled: open && term.length >= kMinLength,
    queryFn: () => {
      // The api holds no label table, so the classes whose Vietnamese label matches travel with the term (KEHOACH 10.12).
      const labels = matching(term);
      return api<Reply>(`/search?q=${encodeURIComponent(term)}${labels.length > 0 ? `&labels=${encodeURIComponent(labels.join(","))}` : ""}`);
    },
  });
  const loading = wanted.length >= kMinLength && (wanted !== term || found.isFetching);

  const piles = useMemo<Pile[]>(() => {
    const needle = fold(typed.trim());
    const pages = entriesFor(role, reach)
      .flatMap((group) => group.entries.flatMap((entry) => entry.members.map((member) => ({ entry, member }))))
      .map(({ entry, member }) => ({
        id: `page:${member.href}`,
        title: nav(member.key),
        // A tab's own name says little alone, so its entry rides along: "Phiên bản" of "Dữ liệu".
        detail: entry.members.length > 1 && member.key !== entry.key ? nav(entry.key) : null,
        href: member.href,
        icon: entry.icon,
      }))
      .filter((page) => needle === "" || fold(`${page.title} ${page.detail ?? ""}`).includes(needle));
    const reply = term.length >= kMinLength ? found.data : undefined;
    const shown = (hit: Hit): Pick<Found, "title" | "detail"> => {
      const day = hit.at ? format.dateTime(new Date(hit.at), { dateStyle: "short", timeStyle: "short" }) : null;
      if (hit.kind === "trainingRun") {
        return { title: modelName(hit.title), detail: [day, hit.detail].filter(Boolean).join(" · ") };
      }
      if (hit.kind === "capture" && hit.capture) {
        const kind = hit.capture.mode === "JOURNAL" ? captures("modeJOURNAL") : null;
        return { title: hit.title, detail: [day, kind, hit.capture.labels.map(nameOf).join(", ")].filter(Boolean).join(" · ") };
      }
      if (hit.kind === "job") {
        const step = hit.chain ? jobs("ofChain", { chain: modelName(hit.chain.chain), step: hit.chain.step + 1, steps: hit.chain.steps }) : null;
        return { title: hit.title, detail: [step, day, hit.detail].filter(Boolean).join(" · ") };
      }
      return { title: hit.title, detail: hit.detail || null };
    };
    return [
      { id: "pages", label: t("pages"), items: pages },
      ...KINDS.map((kind) => {
        const more = reply?.more.find((one) => one.kind === kind);
        return {
          id: kind,
          label: t(KIND_KEY[kind]),
          items: [
            ...(reply?.hits ?? [])
              .filter((hit) => hit.kind === kind)
              .map((hit) => ({ id: `${kind}:${hit.id}`, ...shown(hit), href: hit.href, icon: FACE[kind] })),
            ...(more ? [{ id: `more:${kind}`, title: t("seeAll"), detail: null, href: more.href, icon: MagnifyingGlassIcon, more: true }] : []),
          ],
        };
      }),
    ].filter((pile) => pile.items.length > 0);
  }, [typed, term, found.data, role, reach, nav, t, jobs, format, modelName, captures, nameOf]);

  function go(item: Found): void {
    setOpen(false);
    setTyped("");
    router.push(item.href);
  }

  return (
    <>
      <SearchTrigger onOpen={() => setOpen(true)} />

      <CommandPalette.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) {
            setTyped("");
          }
        }}
        items={piles}
        value={typed}
        onValueChange={setTyped}
        itemToStringValue={(pile) => pile.label}
        filter={() => true}
        getSelectableItems={(all) => all.flatMap((pile) => pile.items)}
        onSelect={(item) => go(item)}
      >
        <CommandPalette.Input
          placeholder={t("placeholder")}
          autoComplete="off"
          spellCheck={false}
          // Base UI reports text only at compositionend, and a Vietnamese IME composes a word until space.
          onChange={(event) => setTyped(event.currentTarget.value)}
        />
        <CommandPalette.List>
          <CommandPalette.Results>
            {(pile: Pile) => (
              <CommandPalette.Group key={pile.id} items={pile.items}>
                <CommandPalette.GroupLabel>{pile.label}</CommandPalette.GroupLabel>
                <CommandPalette.Items>
                  {(item: Found) => {
                    const Icon = item.icon;
                    return (
                      <CommandPalette.Item key={item.id} value={item} onClick={() => go(item)}>
                        <span className="flex min-w-0 flex-1 items-center gap-3">
                          <Icon size={16} className="shrink-0 text-kumo-subtle" aria-hidden />
                          <span className="min-w-0">
                            <span className={item.more ? "block truncate text-kumo-subtle" : "block truncate"}>{item.title}</span>
                            {item.detail ? <span className="block truncate text-sm text-kumo-subtle">{item.detail}</span> : null}
                          </span>
                          <ArrowRightIcon size={14} className="ms-auto shrink-0 text-kumo-subtle" aria-hidden />
                        </span>
                      </CommandPalette.Item>
                    );
                  }}
                </CommandPalette.Items>
              </CommandPalette.Group>
            )}
          </CommandPalette.Results>
          {loading ? <CommandPalette.Loading /> : <CommandPalette.Empty>{t("nothing")}</CommandPalette.Empty>}
        </CommandPalette.List>
        <div className="contents pointer-coarse:hidden">
          <CommandPalette.Footer>
            <span className="flex items-center gap-2">
              <kbd className="rounded border border-kumo-hairline bg-kumo-base px-1.5 py-0.5 text-xs">↑↓</kbd>
              <span>{t("walk")}</span>
            </span>
            <span className="flex items-center gap-2">
              <kbd className="rounded border border-kumo-hairline bg-kumo-base px-1.5 py-0.5 text-xs">↵</kbd>
              <span>{t("open")}</span>
            </span>
          </CommandPalette.Footer>
        </div>
      </CommandPalette.Root>
    </>
  );
}
