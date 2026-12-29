/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { h, render } from "/vendor/preact-bundle.js";
import { useState, useEffect, useMemo, useCallback, useRef } from "/vendor/preact-bundle.js";
import { htm } from "/vendor/preact-bundle.js";
const html = htm.bind(h);

import { Storage } from "/core/storage.js";
import { CONSTANTS } from "/core/constants.js";
import { initDebug, setDebug, createDebugger, rawError } from "/lib/debug.js";
const dbg = createDebugger("LibraryApp");
import { applyThemeFromStorage, setupThemeListener } from "/core/theme-engine.js";
import { getQueryParam, updateQueryParams } from "/core/url-state.js";
import { initializeHandlers } from "/handlers/init.js";
import { ProblemsView } from "./views/ProblemsView.js";
import { AnalyticsView } from "./views/AnalyticsView.js";
import { GraphView } from "./views/GraphView.js";
import { SettingsPageView } from "./views/SettingsPageView.js";
import { CanonicalView } from "./views/CanonicalView.js";
import { AIChatsView } from "./views/AIChatsView.js";
import { CoachView } from "./views/CoachView.js";
import { BehaviourBankView } from "./views/BehaviourBankView.js";
import { PartyView } from "./views/PartyView.js";
import { isAIActive, isGamificationActive } from "/core/feature-flags.js";
import { IncognitoBanner } from "../ui/components/IncognitoBanner.js";
import { GitHubOnboardingModal } from "../ui/components/GitHubOnboardingModal.js";
import {
  DuplicateDetectionModal,
  findDuplicates,
  classifyDuplicatePair,
  executeAction,
  pickBetter,
} from "./components/DuplicateDetectionModal.js";
import { BrokenImportsModal } from "./components/BrokenImportsModal.js";
import { markSettingsPendingCommit } from "/core/settings-auto-commit.js";
import { pendingCommitStatus, formatRetryEta } from "/core/pending-commits.js";
import { openOrFocusTab } from "/lib/browser-compat.js";
import { evaluateSetup, SKIPPED_KEY } from "/core/setup-state.js";
import { ErrorBoundary } from "../ui/components/ErrorBoundary.js";

const WELCOME_URL =
  typeof chrome !== "undefined" && chrome.runtime?.id
    ? chrome.runtime.getURL("welcome/welcome.html")
    : "#";

/**
 * The "Complete setup" links stay real anchors — middle-click, copy-link-address
 * and the hover URL preview all keep working — but a plain left click is taken
 * over so it lands on the welcome tab that is already open instead of stacking a
 * second one. Modified clicks are left alone: those are the user explicitly
 * asking for another tab or window.
 */
function onWelcomeClick(e) {
  if (WELCOME_URL === "#") return;
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || (e.button != null && e.button !== 0)) {
    return;
  }
  e.preventDefault();
  openOrFocusTab(WELCOME_URL).catch(() => {});
}

initializeHandlers();
initDebug().catch(() => {});

// Apply saved theme before first render so there's no flash of default styles
applyThemeFromStorage().catch(() => {});
setupThemeListener();

function LibraryApp() {
  const [problems, setProblems] = useState([]);
  const [settings, setSettings] = useState({});
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState("solutions");
  const [searchQuery, setSearchQuery] = useState("");
  const [canonicalLookup, setCanonicalLookup] = useState(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [gitUser, setGitUser] = useState(null);
  const [gitAvatar, setGitAvatar] = useState(null);
  const [showGitHubOnboarding, setShowGitHubOnboarding] = useState(false);
  const [onboardingData, setOnboardingData] = useState({
    username: "",
    token: "",
  });
  const [graphFocusProblem, setGraphFocusProblem] = useState(null);
  const [duplicateGroups, setDuplicateGroups] = useState([]);
  const [pendingAutoSetup, setPendingAutoSetup] = useState(false);
  const [currentDuplicateGroup, setCurrentDuplicateGroup] = useState(null);
  const [setupIncomplete, setSetupIncomplete] = useState(null);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [tokenExpired, setTokenExpired] = useState(false);
  const [reauthBusy, setReauthBusy] = useState(false);
  const [pendingCommitCount, setPendingCommitCount] = useState(0);
  const [nextRetryAt, setNextRetryAt] = useState(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const [importReport, setImportReport] = useState(null);
  const [showBrokenImports, setShowBrokenImports] = useState(false);

  // Ref tracks whether a conflict-resolution modal is currently active.
  // Used by reloadProblems to avoid interrupting an in-progress resolution.
  const conflictActiveRef = useRef(false);
  useEffect(() => {
    conflictActiveRef.current = currentDuplicateGroup !== null;
  }, [currentDuplicateGroup]);

  // Reload problems from IndexedDB (used after import or external change).
  // Also re-checks for duplicates when no conflict modal is currently showing,
  // so that any conflicts re-created by a background sync are shown correctly.
  // Only the first load may blank the workspace with the loading screen. Later
  // reloads arrive from background broadcasts (PROBLEM_SAVED fires after every
  // auto-detected solve, AI-review write-back and self-heal pass), and swapping
  // the active view for a spinner unmounts it — wiping whatever the user has
  // half-typed into a chat box or filter. Those refresh silently instead.
  const initialLoadDoneRef = useRef(false);
  const reloadProblems = useCallback(() => {
    if (!initialLoadDoneRef.current) setLoading(true);
    Storage.getAllProblems()
      .then((p) => {
        initialLoadDoneRef.current = true;
        setProblems(p || []);
        if (!conflictActiveRef.current) {
          const dups = findDuplicates(p || []).sort((a, b) => {
            const isDiff = (g) => classifyDuplicatePair(g[0], g[1]) === "diff-approach";
            return isDiff(b) - isDiff(a);
          });
          setDuplicateGroups(dups);
          if (dups.length > 0) setCurrentDuplicateGroup(dups[0]);
          else setCurrentDuplicateGroup(null);
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  // Count solves stuck uncommitted past the automatic-retry window. Younger
  // keys are commits in flight or ones the 10-minute maintenance alarm has not
  // reached yet, so they don't warrant a banner.
  const refreshPendingCommits = useCallback(() => {
    pendingCommitStatus()
      .then((status) => {
        setPendingCommitCount(status.stale);
        setNextRetryAt(status.nextRetryAt);
      })
      .catch(() => {});
  }, []);

  // Re-read on a timer, not just on mount: the maintenance alarm clears these
  // keys from the service worker, which has no way to tell this page. Without
  // the poll the banner survived the very retry it promised.
  useEffect(() => {
    refreshPendingCommits();
    const timer = setInterval(refreshPendingCommits, 15 * 1000);
    return () => clearInterval(timer);
  }, [refreshPendingCommits]);

  const retryPendingCommits = useCallback(() => {
    if (!window.chrome?.runtime?.sendMessage) return;
    setRetryBusy(true);
    chrome.runtime
      .sendMessage({ type: "RESYNC_ALL", mode: "bulk" })
      .catch(() => {})
      .finally(() => {
        setRetryBusy(false);
        refreshPendingCommits();
      });
  }, [refreshPendingCommits]);

  // Records verification flagged as matching no live URL on their platform.
  const brokenProblems = useMemo(() => problems.filter((p) => p.urlBroken), [problems]);

  // Update a single problem in state (called after modal edit saves to IndexedDB)
  const handleProblemUpdate = useCallback((updated) => {
    setProblems((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }, []);

  // Remove a problem from state (called after modal delete removes from IndexedDB)
  const handleProblemDelete = useCallback((id) => {
    setProblems((prev) => prev.filter((p) => p.id !== id));
  }, []);

  // Load canonical map and build a fast lookup (tolerates multiple JSON shapes)
  useEffect(() => {
    Promise.all([
      fetch(CONSTANTS.URLS.CANONICAL_MAP_RAW, { cache: "default" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      Storage.getLocalCanonicalEntries().catch(() => []),
    ])
      .then(([cdnData, localEntries]) => {
        const lookup = new Map(); // "platform:slug" → { id, title }

        // 1. Populate from CDN
        if (cdnData) {
          const entries = Array.isArray(cdnData) ? cdnData : cdnData.entries || [];
          for (const e of entries) {
            const id = e.canonicalId || e.slug;
            const title = e.canonicalTitle || e.title || id;
            if (!id) continue;

            const aliases = Array.isArray(e.aliases)
              ? e.aliases
              : e.platforms || e.aliases
                ? Object.entries(e.platforms || e.aliases).map(([p, s]) => ({
                    platform: p,
                    slug: s,
                  }))
                : [];

            for (const a of aliases) {
              if (a.platform && a.slug) {
                lookup.set(`${a.platform}:${a.slug}`, { id, title, topic: e.topic, tags: e.tags });
              }
            }
          }
        }

        // 2. Populate/Override from Local Entries
        if (Array.isArray(localEntries)) {
          for (const e of localEntries) {
            const id = e.canonicalId;
            const title = e.canonicalTitle || id;
            if (!id) continue;

            const aliases = Array.isArray(e.aliases) ? e.aliases : [];
            for (const a of aliases) {
              if (a.platform && a.slug) {
                lookup.set(`${a.platform}:${a.slug}`, { id, title, topic: e.topic, tags: e.tags });
              }
            }
          }
        }

        setCanonicalLookup(lookup);
      })
      .catch(() => {});
  }, [problems]);

  // Enrich raw problems with canonical data (computed, not persisted)
  const enrichedProblems = useMemo(() => {
    if (!canonicalLookup || !problems.length) return problems;
    return problems.map((p) => {
      const key = `${p.platform}:${p.titleSlug || p.id}`;
      const canon = canonicalLookup.get(key);
      if (!canon || p.canonical?.id === canon.id) return p;
      return { ...p, canonical: canon };
    });
  }, [problems, canonicalLookup]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await Storage.repairGFGTimestamps();
      } catch (_) {}
      if (!mounted) return;
      Promise.all([Storage.getAllProblems(), Storage.getSettings()])
        .then(([p, s]) => {
          if (!mounted) return;
          setProblems(p || []);
          setSettings(s || {});
          // Hydrate display state from saved settings (avatar + username)
          if (s?.github_avatar) setGitAvatar(s.github_avatar);
          if (s?.github_username) setGitUser(s.github_username);

          // Check for duplicate problems — diff-approach groups first so the
          // user handles manual decisions before 10-second auto-resolvers run.
          // Uses classifyDuplicatePair so sort order matches what the modal renders.
          const dups = findDuplicates(p || []).sort((a, b) => {
            const isDiff = (g) => classifyDuplicatePair(g[0], g[1]) === "diff-approach";
            return isDiff(b) - isDiff(a);
          });
          setDuplicateGroups(dups);
          if (dups.length > 0) {
            setCurrentDuplicateGroup(dups[0]);
          }

          // Resolve GitHub user via OAuth token only — no PAT fallback.
          // Validates the token against /user on every load; if the token
          // is revoked or invalid the user is prompted to reconnect inline.
          Storage.getAuthToken("github").then(async (oauthToken) => {
            const hasRepo = !!(s?.github_repo || s?.gitRepo);
            if (!oauthToken) {
              // Never authenticated — show first-time setup prompt.
              // setup state is computed by the effect below
              return;
            }
            // Inject into local settings state so the Git panel "Connected" indicator works.
            // This is display-only — never persisted to chrome.storage.
            if (mounted) {
              setSettings((prev) => ({ ...prev, github_token: oauthToken }));
            }
            try {
              const res = await fetch(`${CONSTANTS.GIT_PROVIDERS.github.apiBase}/user`, {
                headers: { Authorization: `Bearer ${oauthToken}` },
              });
              if (!res.ok) {
                if (res.status === 401) {
                  // Token revoked or invalidated by GitHub — clear and show expired banner.
                  await Storage.setAuthToken("github", "");
                  if (mounted) {
                    setSettings((prev) => ({ ...prev, github_token: "" }));
                    setGitUser(null);
                    setTokenExpired(true);
                  }
                }
                return;
              }
              const u = await res.json();
              if (!mounted) return;
              if (u?.login) setGitUser(u.login);
              if (u?.avatar_url && !s?.github_avatar) setGitAvatar(u.avatar_url);
            } catch (_) {
              // Network failure — don't clear the token, don't show expired banner.
            }
          });
        })
        .finally(() => mounted && setLoading(false));
    })();
    return () => (mounted = false);
  }, []);

  useEffect(() => {
    const tab = getQueryParam("tab", "");
    const q = getQueryParam("q", "");
    const allowed = new Set([
      "solutions",
      "archive", // "archive" kept as alias for old URLs
      "analytics",
      "graph",
      "ai-chats",
      "behaviour-bank",
      "coach",
      "canonical",
      "party",
      "settings",
      "search",
    ]);
    if (allowed.has(tab)) setActiveTab(tab === "archive" ? "solutions" : tab);
    if (q) setSearchQuery(q);
    // A one-shot instruction, so it has to leave the URL the moment it is read.
    // Two things break otherwise: a reload of this tab re-opens the modal, and
    // — because `openOrFocusTab` only navigates when the wanted URL differs
    // from the open one — a second "Set up repository" click from the welcome
    // page just focuses this tab without remounting, so nothing happens at all.
    if (getQueryParam("openSetup") === "true") {
      // Once per tab session. The URL is cleaned just below, but a reload can
      // still replay it (restored history entry, a copied link, the side panel
      // re-opening its last URL), and "Repository Connected" popping up again
      // on every refresh reads as the extension having lost its state.
      let alreadyHandled = false;
      try {
        alreadyHandled = sessionStorage.getItem("cl_auto_setup_done") === "1";
        sessionStorage.setItem("cl_auto_setup_done", "1");
      } catch (_) {}
      if (!alreadyHandled) setPendingAutoSetup(true);
      updateQueryParams({ openSetup: null });
    }
  }, []);

  // Auto-open repo setup modal when navigated here with ?openSetup=true
  useEffect(() => {
    if (!loading && pendingAutoSetup) {
      setPendingAutoSetup(false);
      // "Set up" has nothing to do for a repo that is already linked. The
      // explicit "Change repo" button still opens the modal for that.
      Storage.getSettings()
        .then((s) => {
          if (!(s?.github_repo || s?.gitRepo)) handleSetupRepo();
        })
        .catch(() => handleSetupRepo());
    }
  }, [loading, pendingAutoSetup]);

  // The mount effect above reads ?tab= and calls setActiveTab, but that update
  // is not applied until the next render — so on the first run activeTab is
  // still "solutions" and this effect would write tab=solutions over the URL
  // it was just told to open. Skip that first run.
  const urlSyncReady = useRef(false);
  useEffect(() => {
    if (!urlSyncReady.current) {
      urlSyncReady.current = true;
      return;
    }
    updateQueryParams({
      tab: activeTab,
      q: activeTab === "search" && searchQuery ? searchQuery : null,
    });
  }, [activeTab, searchQuery]);

  // Core OAuth post-processing: save token, fetch user info, update all state.
  // Called from both the window message listener (popup path) and the storage
  // change listener (COOP relay path via service worker).
  const processOAuthToken = useCallback(async (token, provider = "github") => {
    if (!token || provider !== "github") return;
    dbg.log(`processOAuthToken(): received ${provider} token`);
    try {
      dbg.log(`processOAuthToken(): saving token to storage...`);
      await Storage.setAuthToken("github", token);
      dbg.log(`processOAuthToken(): ✓ token saved — fetching GitHub user info`);

      const userRes = await fetch("https://api.github.com/user", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!userRes.ok) {
        dbg.error(
          `processOAuthToken(): GitHub /user returned ${userRes.status} — token may be invalid`,
        );
        alert(
          `GitHub authentication failed (HTTP ${userRes.status}). Please try connecting again.`,
        );
        throw new Error(`GitHub /user returned ${userRes.status}`);
      }
      const user = await userRes.json();
      dbg.log(`processOAuthToken(): ✓ GitHub user=${user.login}`);

      const currentSettings = await Storage.getSettings();
      const hasRepo = !!(currentSettings?.github_repo || currentSettings?.gitRepo);
      dbg.log(`processOAuthToken(): hasRepo=${hasRepo}`);

      const patch = { github_username: user.login };
      if (!currentSettings?.github_owner) patch.github_owner = user.login;
      // avatars.githubusercontent.com is a public CDN — store URL directly, never fetch().
      if (user.avatar_url) patch.github_avatar = user.avatar_url;
      const updatedSettings = await Storage.updateSettings(patch);
      dbg.log(`processOAuthToken(): ✓ settings saved`);

      // Always hand the modal the newest token, open or not: after a scope
      // upgrade (read:org) the old one would otherwise keep being used by a
      // modal that is already on screen.
      setOnboardingData({ username: user.login, token });
      if (!hasRepo) {
        dbg.log(`processOAuthToken(): no repo configured — opening onboarding modal`);
        setShowGitHubOnboarding(true);
      }

      setGitUser(user.login);
      setGitAvatar(user.avatar_url || null);
      setSettings(updatedSettings);
      setTokenExpired(false);
      dbg.log(`processOAuthToken(): ✓ complete — user=${user.login}, showOnboarding=${!hasRepo}`);
    } catch (e) {
      rawError("[CodeLedger:LibraryApp] processOAuthToken(): FATAL —", e?.message || e);
    }
  }, []); // useState setters are stable references — no deps needed

  // There is deliberately no window.message OAuth listener here.
  //
  // It used to trust CONSTANTS.URLS.AUTH_WORKER's origin, which is the same
  // origin as the whole public marketing site — and library.html is web-accessible
  // to that origin. So any script running anywhere on codeledger.vkrishna04.me
  // could window.open() this page and post itself a CODELEDGER_AUTH carrying an
  // attacker's token, repointing the user's ledger at the attacker's repository.
  // An origin allowlist cannot fix that when the trusted origin *is* the site.
  //
  // Nothing was lost by removing it: the worker's callback page posts with
  // targetOrigin = its own origin and to its own window only (see
  // authCallbackHtml in worker/src/index.js), so it could never reach this
  // chrome-extension:// page in the first place. The real delivery path is
  // presence-marker.js → auth.tokens → the storage.onChanged listener below.
  // If a cross-window listener is ever genuinely needed, use
  // isTrustedAuthMessage() from lib/oauth-message.js and bind it to a nonce.

  // Listen for import complete broadcast from the service worker
  useEffect(() => {
    if (!window.chrome?.runtime?.onMessage) return;
    const handleImportComplete = (msg) => {
      if (msg?.type !== "CODELEDGER_IMPORT_COMPLETE") return;
      setImportReport({
        saved: msg.saved || 0,
        autoMerged: msg.autoMerged || 0,
        conflicts: msg.conflicts || 0,
        missingCode: msg.missingCode || 0,
        missingTags: msg.missingTags || 0,
      });
      reloadProblems();
    };
    chrome.runtime.onMessage.addListener(handleImportComplete);
    return () => chrome.runtime.onMessage.removeListener(handleImportComplete);
  }, [reloadProblems]);

  // Re-auth prompt: service worker broadcasts this when any GitHub call returns 401.
  useEffect(() => {
    if (!window.chrome?.runtime?.onMessage) return;
    const handleReauthRequired = (msg) => {
      if (msg?.type !== "GITHUB_REAUTH_REQUIRED") return;
      setSettings((prev) => ({ ...prev, github_token: "" }));
      setGitUser(null);
      setTokenExpired(true);
    };
    chrome.runtime.onMessage.addListener(handleReauthRequired);
    return () => chrome.runtime.onMessage.removeListener(handleReauthRequired);
  }, []);

  // COOP relay path: content script on callback page writes token directly to storage.
  // We watch storage here so this works for both regular tabs and Firefox sidebar
  // (chrome.tabs.query misses sidebar views).
  useEffect(() => {
    if (!chrome?.storage?.onChanged) return;
    const handleStorageAuth = (changes) => {
      const tokenChanges = changes[CONSTANTS.SK.AUTH_TOKENS];
      if (!tokenChanges) return;
      const token = (tokenChanges.newValue || {})["github"];
      const old = (tokenChanges.oldValue || {})["github"];
      dbg.log(
        `handleStorageAuth(): auth.tokens changed — token ${token ? "present" : "absent"}, changed=${token !== old}`,
      );
      if (token && token !== old) {
        dbg.log(`handleStorageAuth(): new github token detected — calling processOAuthToken`);
        processOAuthToken(token, "github").catch((e) =>
          rawError(
            "[CodeLedger:LibraryApp] handleStorageAuth(): processOAuthToken threw:",
            e?.message || e,
          ),
        );
      }
    };
    chrome.storage.onChanged.addListener(handleStorageAuth);
    return () => chrome.storage.onChanged.removeListener(handleStorageAuth);
  }, [processOAuthToken]);

  // Keep `settings` (and what is derived from it) in step with storage.
  //
  // `settings` is read once at mount. Everything that changes it from another
  // context — the welcome page's setup flow, the onboarding modal in a second
  // tab, the service worker, a sync from another device — wrote to storage and
  // this page never heard: the banner kept saying "Setup incomplete", the Git
  // panel showed "?" for the account and "/My-DSA-Life" for the repo, until a
  // manual reload. The header looked right only because it reads its own copy
  // (`gitUser`), which is why the page disagreed with itself.
  useEffect(() => {
    if (!chrome?.storage?.onChanged) return;
    const onSettingsStorage = (changes, area) => {
      if (area && area !== "local") return;
      const change = changes[CONSTANTS.SK.SETTINGS];
      if (!change?.newValue) return;
      const next = change.newValue;
      // github_token is injected for display and never stored — keep it.
      setSettings((prev) => ({ ...next, github_token: prev?.github_token || "" }));
      if (next.github_username) setGitUser(next.github_username);
      if (next.github_avatar) setGitAvatar(next.github_avatar);
      const hasRepo = !!(next.github_repo || next.gitRepo);
      // Only complete when there is a token too: a linked repo with no sign-in
      // is still an incomplete setup.
      if (hasRepo) {
        Storage.getAuthToken("github")
          .then(() => {})
          .catch(() => {});
      }
    };
    chrome.storage.onChanged.addListener(onSettingsStorage);
    return () => chrome.storage.onChanged.removeListener(onSettingsStorage);
  }, []);

  // The account name the header shows (`gitUser`) comes from a live /user call;
  // the settings copy can lag or be missing. Give the settings views the same
  // answer so they cannot contradict the header. Memoized: panels key effects
  // on this object, and a new one every render would re-run them forever.
  const viewSettings = useMemo(
    () =>
      gitUser && !settings?.github_username ? { ...settings, github_username: gitUser } : settings,
    [settings, gitUser],
  );

  // Refresh problem list when service worker saves a new problem (e.g. auto-detected solve).
  useEffect(() => {
    if (!window.chrome?.runtime?.onMessage) return;
    const handleProblemSaved = (msg) => {
      if (msg?.type !== "PROBLEM_SAVED") return;
      reloadProblems();
    };
    chrome.runtime.onMessage.addListener(handleProblemSaved);
    return () => chrome.runtime.onMessage.removeListener(handleProblemSaved);
  }, [reloadProblems]);

  // The GFG verification sweep finished — pick up repaired slugs and any new
  // urlBroken flags so the review banner appears without a manual refresh.
  useEffect(() => {
    if (!window.chrome?.runtime?.onMessage) return;
    const handleVerifyDone = (msg) => {
      if (msg?.type !== "GFG_VERIFY_DONE") return;
      reloadProblems();
    };
    chrome.runtime.onMessage.addListener(handleVerifyDone);
    return () => chrome.runtime.onMessage.removeListener(handleVerifyDone);
  }, [reloadProblems]);

  const handleOnboardingComplete = async () => {
    setShowGitHubOnboarding(false);
    // Refresh settings to reflect repo setup
    const updated = await Storage.getSettings();
    setSettings(updated || {});
  };

  const handleDuplicateResolved = useCallback(
    (deletedId, action) => {
      // Remove the resolved duplicate from state
      setProblems((prev) => prev.filter((p) => p.id !== deletedId));
      // Move to next duplicate group if any remain
      if (duplicateGroups.length > 0) {
        const nextGroup = duplicateGroups.slice(1);
        if (nextGroup.length > 0) {
          setDuplicateGroups(nextGroup);
          setCurrentDuplicateGroup(nextGroup[0]);
        } else {
          setDuplicateGroups([]);
          setCurrentDuplicateGroup(null);
          // All conflicts resolved — sync remote immediately so deleted duplicates
          // are removed from GitHub before the next scheduled maintenance window.
          if (typeof chrome !== "undefined" && chrome.runtime?.id) {
            chrome.runtime.sendMessage({ type: "RESYNC_ALL", mode: "bulk" }).catch(() => {});
          }
        }
      }
    },
    [duplicateGroups],
  );

  const autoResolveAllSame = useCallback(async () => {
    const sameGroups = duplicateGroups.filter(
      (g) => g.length >= 2 && classifyDuplicatePair(g[0], g[1]) === "same-code",
    );
    const deletedIds = [];
    for (const g of sameGroups) {
      const [first, second] = g;
      const side = pickBetter(first, second);
      const action = side === "first" ? "keep-first" : "keep-second";
      try {
        const deletedId = await executeAction(action, first, second);
        deletedIds.push(deletedId);
      } catch (e) {
        // non-fatal — continue resolving others
      }
    }
    if (deletedIds.length > 0) {
      setProblems((prev) => prev.filter((p) => !deletedIds.includes(p.id)));
      if (typeof chrome !== "undefined" && chrome.runtime?.id) {
        chrome.runtime.sendMessage({ type: "RESYNC_ALL", mode: "bulk" }).catch(() => {});
      }
    }
    const remaining = duplicateGroups.filter(
      (g) => !(g.length >= 2 && classifyDuplicatePair(g[0], g[1]) === "same-code"),
    );
    setDuplicateGroups(remaining);
    if (remaining.length === 0) {
      setCurrentDuplicateGroup(null);
    } else {
      setCurrentDuplicateGroup(remaining[0]);
    }
  }, [duplicateGroups]);

  // Called from the Git panel "Set up repository" / "Change repo" button
  const handleSetupRepo = useCallback(
    async (token, _owner) => {
      const t = token || (await Storage.getAuthToken("github").catch(() => null));
      if (!t) {
        // No token — start OAuth so the user can authenticate first.
        // After OAuth completes, processOAuthToken auto-opens the onboarding modal.
        triggerReauth();
        return;
      }
      // Validate the token before opening the modal — stale PATs produce 401s
      // inside GitHubOnboardingModal which are confusing and show no clear error.
      const userRes = await fetch("https://api.github.com/user", {
        headers: { Authorization: `Bearer ${t}` },
      }).catch(() => null);
      if (!userRes?.ok) {
        if (userRes?.status === 401) {
          await Storage.setAuthToken("github", "").catch(() => {});
          setGitUser(null);
          setTokenExpired(true);
        } else {
          // Network error or other transient failure — still try to open the modal
          // with whatever username we have cached so the user isn't blocked.
          if (gitUser) {
            setOnboardingData({ username: gitUser, token: t });
            setShowGitHubOnboarding(true);
          }
        }
        return;
      }
      const user = await userRes.json();
      setOnboardingData({ username: user.login || gitUser || "", token: t });
      setShowGitHubOnboarding(true);
    },
    [gitUser],
  );

  // Inline OAuth reconnect — opens the OAuth popup without navigating away.
  // Token arrives via the COOP relay path (content script → storage → handleStorageAuth).
  const triggerReauth = useCallback(() => {
    const authUrl = `${CONSTANTS.URLS.AUTH_WORKER}/auth/github`;
    dbg.log(`triggerReauth(): opening OAuth popup → ${authUrl}`);
    setReauthBusy(true);
    // Remember what is stored now, so a popup that is closed without finishing
    // sign-in cannot hand the old (possibly expired) token back as if it were new.
    const previous = Storage.getAuthToken("github").catch(() => "");
    const popup = window.open(authUrl, "OAuth", "width=600,height=700");
    if (!popup) {
      setReauthBusy(false);
      dbg.warn(`triggerReauth(): popup blocked — user needs to allow popups`);
      alert("Please allow popups for this page to reconnect GitHub.");
      return;
    }
    dbg.log(`triggerReauth(): popup opened — polling for close`);
    // Stop spinner once popup closes (success clears tokenExpired via processOAuthToken).
    // Firefox: COOP navigation makes popup a "dead object" — treat that as closed.
    const poll = setInterval(() => {
      let closed = false;
      try {
        closed = popup.closed;
      } catch {
        closed = true;
      }
      if (closed) {
        clearInterval(poll);
        dbg.log(`triggerReauth(): popup closed — checking storage for token`);
        setReauthBusy(false);
        // Firefox fallback: the tabs.onUpdated relay writes storage and closes the tab,
        // but if that completes slightly after the popup.closed poll fires, add a short
        // retry loop so we still catch the token without needing onChanged to fire.
        let attempts = 0;
        const checkToken = setInterval(() => {
          Promise.all([Storage.getAuthToken("github"), previous])
            .then(([t, before]) => {
              if (t && t !== before) {
                clearInterval(checkToken);
                dbg.log(`triggerReauth(): token found in storage — processing`);
                processOAuthToken(t, "github").catch((e) =>
                  rawError(
                    "[CodeLedger:LibraryApp] triggerReauth(): processOAuthToken after close failed:",
                    e?.message,
                  ),
                );
              } else if (++attempts >= 20) {
                clearInterval(checkToken);
                dbg.log(
                  `triggerReauth(): no token after 10 s — onChanged relay will handle it if relay succeeded`,
                );
              }
            })
            .catch(() => clearInterval(checkToken));
        }, 500);
      }
    }, 500);
  }, []);

  const openProblemInGraph = useCallback((problem) => {
    if (!problem) return;
    setGraphFocusProblem({ ...problem });
    setActiveTab("graph");
  }, []);

  // A tab can disappear from the sidebar while it is the one on screen — the
  // last AI provider gets switched off, or streaks do. Waiting for `loading`
  // means an old `?tab=ai-chats` link is not bounced before settings arrive.
  useEffect(() => {
    if (loading) return;
    if ((activeTab === "ai-chats" || activeTab === "behaviour-bank") && !isAIActive(settings))
      setActiveTab("solutions");
    if (activeTab === "party" && !isGamificationActive(settings)) setActiveTab("solutions");
  }, [loading, activeTab, settings]);

  const navItems = [
    { id: "solutions", label: "Solutions", icon: "💡" },
    { id: "coach", label: "Coach", icon: "🧭" },
    { id: "analytics", label: "Analytics", icon: "📈" },
    { id: "graph", label: "Graph", icon: "🔗" },
    // Same reasoning as Party below: with no provider switched on there is
    // nothing here but an explanation of why there is nothing here.
    ...(isAIActive(settings)
      ? [
          { id: "ai-chats", label: "AI Chats", icon: "🤖" },
          // Insights, roadmap and skills are all written by and read back into
          // the AI prompts. With no provider they are three empty lists.
          { id: "behaviour-bank", label: "Behaviour Bank", icon: "🧠" },
        ]
      : []),
    { id: "canonical", label: "Canonical", icon: "🔀" },
    // Party compares streaks and points, so it has nothing to show when the
    // streak system is off. The tab is hidden rather than shown-and-empty.
    ...(isGamificationActive(settings) ? [{ id: "party", label: "Party", icon: "🎉" }] : []),
    { id: "settings", label: "Settings", icon: "⚙️" },
  ];

  // "Complete setup" stays until every checklist step is done or skipped, not
  // merely until a repo is linked. Skipping happens on the welcome tab, which is
  // another page, so its localStorage write is picked up through the storage event.
  const [setupTick, setSetupTick] = useState(0);
  useEffect(() => {
    const onStorage = (e) => {
      if (!e || e.key === SKIPPED_KEY || e.key === null) setSetupTick((t) => t + 1);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);
  useEffect(() => {
    if (loading) return undefined;
    let live = true;
    evaluateSetup(settings, problems)
      .then((r) => live && setSetupIncomplete(r.outstanding))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [
    loading,
    settings?.github_repo,
    settings?.gitRepo,
    settings?.github_owner,
    settings?.github_token,
    problems.length,
    setupTick,
    gitUser,
  ]);

  const handleSettingsChange = async (key, value) => {
    // Only the keys this change actually touches are written. `settings` here
    // is React state that may be minutes old, and writing all of it back would
    // undo everything the service worker stored while this page sat open.
    const patch = { [key]: value };

    if (key === "incognitoMode") {
      const durations = {
        "1h": 3600000,
        "4h": 14400000,
        "24h": 86400000,
      };
      if (value === "off") {
        patch.incognitoExpiry = 0;
      } else if (value === "forever") {
        patch.incognitoExpiry = -1;
      } else if (durations[value]) {
        patch.incognitoExpiry = Date.now() + durations[value];
      }
    }

    // When the user changes the target repo or owner, invalidate the cached
    // git_active_primary so commits go to the new repo immediately.
    if (key === "github_repo" || key === "github_owner") {
      patch.git_active_primary = undefined;
    }

    const next = { ...(settings || {}), ...patch };
    if ("git_active_primary" in patch) delete next.git_active_primary;

    // GitHub OAuth tokens should NOT be stored in settings — they belong in auth.tokens.
    // Only update state locally for OAuth fields; the actual token is saved by handleOAuthMessage.
    const isOAuthField = ["github_token", "gitlab_token", "bitbucket_token"].includes(key);

    setSettings(next);

    // Skip persisting OAuth tokens to settings (they live in auth.tokens).
    // For other fields, save normally.
    if (!isOAuthField) {
      try {
        await Storage.updateSettings(patch);
        if (key === "debugMode") {
          await Storage.setDebugEnabled(value);
          setDebug(value); // update live state in this page without reload
        }
        markSettingsPendingCommit().catch(() => {});
      } catch (e) {
        // noop
      }
    }
  };

  const renderActiveView = () => {
    if (loading)
      return html`<p class="text-[10px] uppercase tracking-[0.2em] text-slate-500 font-bold p-8">
        Loading workspace...
      </p>`;

    if (activeTab === "search")
      return html`<${ProblemsView}
        problems=${enrichedProblems}
        searchQuery=${searchQuery}
        onProblemUpdate=${handleProblemUpdate}
        onProblemDelete=${handleProblemDelete}
        settings=${settings}
        onOpenGraphProblem=${openProblemInGraph}
        onNavigate=${setActiveTab}
      />`;

    if (activeTab === "solutions")
      return html`<${ProblemsView}
        problems=${enrichedProblems}
        onProblemUpdate=${handleProblemUpdate}
        onProblemDelete=${handleProblemDelete}
        settings=${settings}
        onOpenGraphProblem=${openProblemInGraph}
        onNavigate=${setActiveTab}
      />`;
    if (activeTab === "analytics")
      return html`<${AnalyticsView} problems=${enrichedProblems} onNavigate=${setActiveTab} />`;
    if (activeTab === "graph")
      return html`<${GraphView}
        problems=${enrichedProblems}
        settings=${settings}
        focusProblem=${graphFocusProblem}
        onFocusProblemHandled=${() => setGraphFocusProblem(null)}
        onProblemDelete=${handleProblemDelete}
        onProblemUpdate=${handleProblemUpdate}
        onNavigate=${setActiveTab}
      />`;
    if (activeTab === "ai-chats")
      return html`<${AIChatsView}
        copyableEnabled=${settings?.aiCopyable === true}
        problems=${enrichedProblems}
        settings=${settings}
        onSettingsChange=${handleSettingsChange}
      />`;
    if (activeTab === "coach") return html`<${CoachView} problems=${enrichedProblems} />`;
    if (activeTab === "behaviour-bank")
      return html`<${BehaviourBankView} problems=${enrichedProblems} onNavigate=${setActiveTab} />`;
    if (activeTab === "canonical") return html`<${CanonicalView} problems=${enrichedProblems} />`;
    if (activeTab === "party")
      return html`<${PartyView}
        problems=${enrichedProblems}
        settings=${settings}
        onSettingsChange=${handleSettingsChange}
      />`;
    if (activeTab === "settings")
      return html`<${SettingsPageView}
        settings=${viewSettings}
        onSettingsChange=${handleSettingsChange}
        onSetupRepo=${handleSetupRepo}
        onConnect=${triggerReauth}
      />`;

    return html`<p class="text-slate-400">Unknown view</p>`;
  };

  return html`
    <div class="flex flex-col h-full w-full bg-[var(--cl-bg)]">
      <header
        class="h-16 border-b border-white/5 flex items-center justify-between px-6 bg-[var(--cl-surface)] shrink-0"
      >
        <div class="flex items-center gap-3">
          <button
            onClick=${() => setSidebarCollapsed(!sidebarCollapsed)}
            class="p-2 rounded hover:bg-white/5"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path
                d="M4 6H20"
                stroke="#94a3b8"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
              <path
                d="M4 12H20"
                stroke="#94a3b8"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
              <path
                d="M4 18H14"
                stroke="#94a3b8"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <img
            src="../assets/images/icon-dark-bg.png"
            class="w-8 h-8 object-contain drop-shadow-[0_0_15px_rgba(6,182,212,0.4)]"
            alt="CL Logo"
          />
          <h1 class="text-lg font-semibold tracking-tight">
            CodeLedger <span class="text-cyan-400">Library</span>
          </h1>
        </div>

        <div class="flex items-center gap-6">
          <div class="flex items-center gap-2">
            <div
              class="w-2 h-2 rounded-full ${typeof chrome !== "undefined" && chrome.runtime?.id
                ? "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]"
                : "bg-slate-600"}"
            ></div>
            <span
              class="text-xs font-mono uppercase tracking-widest ${typeof chrome !== "undefined" &&
              chrome.runtime?.id
                ? "text-emerald-500/80"
                : "text-slate-500"}"
              >${typeof chrome !== "undefined" && chrome.runtime?.id ? "Extension" : "Web"}</span
            >
          </div>
          <button
            onClick=${reloadProblems}
            title="Reload problems from local database"
            class="p-1.5 rounded-lg text-slate-500 hover:text-slate-300 hover:bg-white/5 transition-colors"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <polyline points="23 4 23 10 17 10" />
              <polyline points="1 20 1 14 7 14" />
              <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
            </svg>
          </button>
          <div class="h-4 w-px bg-white/10"></div>
          <div class="flex items-center gap-3">
            ${gitUser
              ? html`
                  <div class="flex items-center gap-2">
                    ${gitAvatar
                      ? html`<img src=${gitAvatar} alt="avatar" class="w-6 h-6 rounded-full" />`
                      : html`<div
                          class="w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]"
                        ></div>`}
                    <span class="text-xs font-mono text-emerald-500/80">${gitUser}</span>
                    ${settings.github_repo || settings.gitRepo
                      ? (() => {
                          const owner =
                            settings.github_owner?.trim() || settings.github_username || gitUser;
                          const repoUrl = owner
                            ? `https://github.com/${owner}/${settings.github_repo || settings.gitRepo}`
                            : null;
                          return repoUrl
                            ? html`<a
                                href=${repoUrl}
                                target="_blank"
                                rel="noreferrer"
                                class="text-xs text-slate-400 hover:text-cyan-400 border border-white/10 hover:border-cyan-500/30 px-2 py-0.5 rounded transition-colors"
                                >Repo ↗</a
                              >`
                            : "";
                        })()
                      : ""}
                  </div>
                `
              : html`<a
                  onClick=${(e) => {
                    e.preventDefault();
                    setActiveTab("settings");
                  }}
                  href="#"
                  class="text-xs text-slate-400 hover:text-cyan-400 border border-white/10 hover:border-cyan-500/30 px-2 py-1 rounded transition-colors"
                  >Connect GitHub</a
                >`}
          </div>
        </div>
      </header>

      ${importReport &&
      html`
        <div
          class="px-4 py-3 bg-emerald-900/30 border-b border-emerald-500/20 flex items-center gap-3 flex-wrap text-sm shrink-0"
        >
          <span class="text-emerald-300 font-medium">Import complete:</span>
          <span class="text-slate-300">${importReport.saved} saved</span>
          ${importReport.autoMerged > 0 &&
          html`<span class="text-slate-400">· ${importReport.autoMerged} auto-merged</span>`}
          ${importReport.conflicts > 0 &&
          html`<span class="text-amber-300"
            >· ${importReport.conflicts} conflict${importReport.conflicts === 1 ? "" : "s"} need
            review</span
          >`}
          ${importReport.missingCode > 0 &&
          html`<span class="text-slate-400"
            >· ${importReport.missingCode} queued for code recovery</span
          >`}
          ${importReport.missingTags > 0 &&
          html`<span class="text-slate-400"
            >· ${importReport.missingTags} queued for tag refresh</span
          >`}
          <div class="ml-auto flex gap-2">
            ${importReport.conflicts > 0 &&
            html`
              <button
                onClick=${() => {
                  // The dedup review queue lives on the Git panel; the settings
                  // view reads settingsTab once at mount, so set it first.
                  updateQueryParams({ settingsTab: "git" });
                  setActiveTab("settings");
                  setImportReport(null);
                }}
                class="px-3 py-1 text-xs rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-200 hover:bg-amber-500/25 transition-colors"
              >
                View conflicts
              </button>
            `}
            <button
              onClick=${() => setImportReport(null)}
              class="px-3 py-1 text-xs rounded-lg bg-white/5 border border-white/10 text-slate-400 hover:text-slate-200 transition-colors"
            >
              Dismiss
            </button>
          </div>
        </div>
      `}

      <main class="flex-1 flex overflow-hidden min-h-0">
        <aside
          style=${{ width: sidebarCollapsed ? "72px" : "260px" }}
          class="border-r border-white/5 bg-[var(--cl-surface)] flex flex-col p-3 shrink-0 transition-all"
        >
          <div class="mb-4">
            <p class="text-[10px] uppercase tracking-[0.2em] text-slate-500 font-bold mb-3 px-2">
              Views
            </p>
            <nav class="space-y-1">
              ${navItems.map(
                (item) => html`
                  <a
                    href="#"
                    onClick=${(e) => {
                      e.preventDefault();
                      setActiveTab(item.id);
                    }}
                    class="flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all ${activeTab ===
                    item.id
                      ? "bg-cyan-500/5 text-cyan-400 border border-cyan-500/20"
                      : "hover:bg-white/5 text-slate-400 border border-transparent"}"
                  >
                    <span class="text-sm font-medium w-6 text-center">${item.icon}</span>
                    ${!sidebarCollapsed
                      ? html`<span class="text-sm font-medium">${item.label}</span>`
                      : ""}
                  </a>
                `,
              )}
            </nav>
          </div>

          ${tokenExpired && !sidebarCollapsed
            ? html`
                <button
                  onClick=${triggerReauth}
                  disabled=${reauthBusy}
                  class="flex items-center gap-2 px-3 py-2 mb-2 w-full rounded-lg bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 hover:bg-rose-500/20 transition-colors disabled:opacity-60 text-left"
                >
                  <span class="shrink-0">⚠</span>
                  <span>${reauthBusy ? "Opening…" : "Token expired — reconnect"}</span>
                </button>
              `
            : tokenExpired && sidebarCollapsed
              ? html`
                  <button
                    onClick=${triggerReauth}
                    disabled=${reauthBusy}
                    title="GitHub token expired — click to reconnect"
                    class="flex items-center justify-center w-10 h-10 mx-auto mb-2 rounded-lg bg-rose-500/10 border border-rose-500/25 text-rose-400 hover:bg-rose-500/20 transition-colors disabled:opacity-60"
                  >
                    ⚠
                  </button>
                `
              : setupIncomplete && !setupDismissed && !sidebarCollapsed
                ? html`
                    <a
                      href=${WELCOME_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick=${onWelcomeClick}
                      class="flex items-center gap-2 px-3 py-2 mb-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300 hover:bg-amber-500/15 transition-colors"
                    >
                      <span>⚠</span>
                      <span>Complete setup</span>
                    </a>
                  `
                : setupIncomplete && !setupDismissed && sidebarCollapsed
                  ? html`
                      <a
                        href=${WELCOME_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick=${onWelcomeClick}
                        title="Setup incomplete — click to complete"
                        class="flex items-center justify-center w-10 h-10 mx-auto mb-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 hover:bg-amber-500/15 transition-colors"
                        >⚠</a
                      >
                    `
                  : ""}

          <div class="mt-auto">
            <div
              class="p-3 rounded-xl bg-gradient-to-br from-white/[0.03] to-transparent border border-white/5"
            >
              ${!sidebarCollapsed
                ? html`
                    <div class="flex items-center justify-between mb-2">
                      <span class="text-[10px] uppercase tracking-wider text-slate-500"
                        >Database Size</span
                      >
                      <span class="text-[10px] font-mono text-cyan-400"
                        >${problems.length} items</span
                      >
                    </div>
                    <div class="w-full h-1 bg-white/10 rounded-full overflow-hidden mb-2">
                      <div
                        class="h-full bg-cyan-500"
                        style=${{
                          width: `${Math.min(100, Math.max(5, (problems.length / 200) * 100))}%`,
                        }}
                      ></div>
                    </div>
                    <p class="mt-2 text-[10px] text-slate-600 italic leading-tight">
                      Local IndexedDB Vault
                    </p>
                  `
                : html`<div class="text-center text-[10px] text-slate-400">
                    ${problems.length}
                  </div>`}
            </div>
          </div>
        </aside>

        <div class="flex-1 bg-[var(--cl-bg)] p-6 overflow-y-auto min-h-0">
          ${tokenExpired
            ? html`
                <div
                  class="mb-4 flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-rose-400 shrink-0 text-base">⚠</span>
                    <div class="min-w-0">
                      <p class="text-xs font-semibold text-rose-300">
                        GitHub authentication expired
                      </p>
                      <p class="text-[11px] text-rose-400/80 mt-0.5">
                        Commits are paused. Reconnect to resume auto-syncing.
                      </p>
                    </div>
                  </div>
                  <button
                    onClick=${triggerReauth}
                    disabled=${reauthBusy}
                    class="shrink-0 px-3 py-1.5 bg-rose-500/20 hover:bg-rose-500/35 disabled:opacity-60 border border-rose-500/30 rounded-lg text-xs font-medium text-rose-200 transition-colors whitespace-nowrap"
                  >
                    ${reauthBusy ? "Opening…" : "Reconnect GitHub →"}
                  </button>
                </div>
              `
            : setupIncomplete && !setupDismissed
              ? html`
                  <div
                    class="mb-4 flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/8 border border-amber-500/20"
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="text-amber-400 shrink-0">⚠</span>
                      <p class="text-xs text-amber-300">
                        ${settings?.github_repo || settings?.gitRepo
                          ? "Your repo is linked. A few setup steps are still open, skip any you do not need."
                          : "Setup incomplete — connect GitHub and link a repo to start auto-committing solutions."}
                      </p>
                    </div>
                    <div class="flex items-center gap-2 shrink-0">
                      <a
                        href=${WELCOME_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick=${onWelcomeClick}
                        class="text-xs text-cyan-400 hover:text-cyan-300 border border-cyan-500/30 hover:bg-cyan-500/10 px-2 py-1 rounded transition-colors whitespace-nowrap"
                        >Complete setup →</a
                      >
                      <button
                        onClick=${() => setSetupDismissed(true)}
                        class="text-slate-500 hover:text-slate-300 text-lg leading-none transition-colors"
                        title="Dismiss"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                `
              : ""}
          ${!tokenExpired && pendingCommitCount > 0
            ? html`
                <div
                  class="mb-4 flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/8 border border-amber-500/20"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-amber-400 shrink-0 text-base">⚠</span>
                    <div class="min-w-0">
                      <p class="text-xs font-semibold text-amber-300">
                        ${pendingCommitCount}${" "}
                        solve${pendingCommitCount === 1 ? " hasn't" : "s haven't"} reached GitHub
                        yet
                      </p>
                      <p class="text-[11px] text-amber-400/80 mt-0.5">
                        They're saved locally and retried automatically.
                        ${formatRetryEta(nextRetryAt)
                          ? ` Next retry ${formatRetryEta(nextRetryAt)}.`
                          : ""}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick=${retryPendingCommits}
                    disabled=${retryBusy}
                    class="shrink-0 px-3 py-1.5 bg-amber-500/20 hover:bg-amber-500/35 disabled:opacity-60 border border-amber-500/30 rounded-lg text-xs font-medium text-amber-200 transition-colors whitespace-nowrap"
                  >
                    ${retryBusy ? "Retrying…" : "Retry now"}
                  </button>
                </div>
              `
            : ""}
          ${brokenProblems.length > 0
            ? html`
                <div
                  class="mb-4 flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-amber-500/8 border border-amber-500/20"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-amber-400 shrink-0 text-base">⚠</span>
                    <div class="min-w-0">
                      <p class="text-xs font-semibold text-amber-300">
                        ${brokenProblems.length} imported
                        problem${brokenProblems.length === 1 ? " has" : "s have"} a broken link
                      </p>
                      <p class="text-[11px] text-amber-400/80 mt-0.5">
                        Their URLs no longer exist on their platform. Review them and remove the
                        ones you don't want — nothing is deleted automatically.
                      </p>
                    </div>
                  </div>
                  <button
                    onClick=${() => setShowBrokenImports(true)}
                    class="shrink-0 px-3 py-1.5 bg-amber-500/20 hover:bg-amber-500/35 border border-amber-500/30 rounded-lg text-xs font-medium text-amber-200 transition-colors whitespace-nowrap"
                  >
                    Review
                  </button>
                </div>
              `
            : ""}
          ${(() => {
            const mode = settings.incognitoMode;
            const expiry = settings.incognitoExpiry ?? 0;
            const active =
              mode &&
              mode !== "off" &&
              mode !== false &&
              (mode === "forever" ||
                mode === true ||
                expiry === -1 ||
                (expiry > 0 && Date.now() < expiry));
            return active
              ? html`<${IncognitoBanner}
                  settings=${settings}
                  onDisable=${() => handleSettingsChange("incognitoMode", "off")}
                />`
              : "";
          })()}
          ${renderActiveView()}
        </div>
      </main>

      ${showBrokenImports
        ? html`
            <${BrokenImportsModal}
              problems=${brokenProblems}
              onClose=${() => setShowBrokenImports(false)}
              onChanged=${reloadProblems}
            />
          `
        : ""}

      <${GitHubOnboardingModal}
        isOpen=${showGitHubOnboarding}
        onComplete=${handleOnboardingComplete}
        username=${onboardingData.username}
        token=${onboardingData.token}
      />

      <!-- Duplicate detection modal -->
      ${currentDuplicateGroup
        ? html`
            <${DuplicateDetectionModal}
              key=${currentDuplicateGroup[0]?.id}
              duplicateGroup=${currentDuplicateGroup}
              remaining=${duplicateGroups.length}
              diffApproachCount=${duplicateGroups.filter(
                (g) => g.length >= 2 && classifyDuplicatePair(g[0], g[1]) === "diff-approach",
              ).length}
              sameCodeCount=${duplicateGroups.filter(
                (g) => g.length >= 2 && classifyDuplicatePair(g[0], g[1]) === "same-code",
              ).length}
              onAutoResolveAll=${autoResolveAllSame}
              onResolve=${handleDuplicateResolved}
              onClose=${() => {
                setCurrentDuplicateGroup(null);
              }}
            />
          `
        : ""}
    </div>
  `;
}

render(
  html`<${ErrorBoundary} label="The library"><${LibraryApp} /><//>`,
  document.getElementById("root"),
);
