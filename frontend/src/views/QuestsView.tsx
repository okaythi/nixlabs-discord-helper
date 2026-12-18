import React, { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { useI18n } from '../context/I18nContext';
import { getDiscordUser } from '../api/discordApi';
import { cacheKey, clearRefreshCache, readRefreshCache, writeRefreshCache, REFRESH_INTERVAL_MS } from '../api/localRefreshCache';
import { discordTokenErrorMessage, formatQuestType } from '../i18n';
import {
  getQuests,
  getQuestProgress,
  completeQuest,
  completeAllQuests,
  cancelQuest,
  subscribeQuestProgress,
} from '../api/questsApi';
import type { Quest, QuestProgressEvent } from '../types/quests';
import { Button } from '../components/common/Button';
import { ProgressBar } from '../components/common/ProgressBar';
import {
  IconSparkles,
  IconPlay,
  IconRefresh,
  IconCheckCircle,
  IconDiscord,
} from '../components/icons';
import { DiscordLoginModal } from '../components/auth/DiscordLoginModal';

const DISCORD_EPOCH = 1420070400000n;
export const QUESTS_PAGE_SIZE = 12;
export const EPHEMERAL_ERROR_MS = 6000;

let lastHandledProgressErrorKey: string | null = null;

function getQuestRecency(q: Quest): number {
  if (q.starts_at) {
    const parsed = Date.parse(q.starts_at);
    if (!isNaN(parsed)) return parsed;
  }
  if (/^\d+$/.test(q.id)) {
    try {
      const val = BigInt(q.id);
      return Number((val >> 22n) + DISCORD_EPOCH);
    } catch {}
  }
  return 0;
}

export function sortQuestsByRecency(quests: Quest[]): Quest[] {
  return [...quests].sort((a, b) => {
    const tsA = getQuestRecency(a);
    const tsB = getQuestRecency(b);
    if (tsA !== tsB) {
      return tsB - tsA; // Most recent (larger timestamp) first
    }
    if (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)) {
      try {
        const valA = BigInt(a.id);
        const valB = BigInt(b.id);
        if (valA !== valB) {
          return valB > valA ? 1 : -1;
        }
      } catch {}
    }
    return b.id.localeCompare(a.id);
  });
}

export const QuestsView: React.FC = () => {
  const { t } = useI18n();
  const [discordId, setDiscordId] = useState<string | null>(null);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const storageKey = discordId ? cacheKey('quests', discordId) : null;

  const [quests, setQuests] = useState<Quest[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibleCount, setVisibleCount] = useState<number>(QUESTS_PAGE_SIZE);

  const [activeProgress, setActiveProgress] = useState<QuestProgressEvent | null>(null);
  const [isTrackingProgress, setIsTrackingProgress] = useState(false);
  const [isStartingQuestId, setIsStartingQuestId] = useState<string | null>(null);
  const [isStartingAll, setIsStartingAll] = useState(false);
  const [isStopping, setIsStopping] = useState(false);

  const [checkedAt, setCheckedAt] = useState(0);
  const startGeneration = useRef(0);
  const cancellationRequested = useRef(false);
  const errorQuestIdRef = useRef<string | null>(null);

  const isTokenError = error === t('discordTokenMissing') || error === t('discordTokenInvalid');

  useEffect(() => {
    if (!error || isTokenError) return;
    const timer = window.setTimeout(() => {
      errorQuestIdRef.current = null;
      setError((current) => (current === error ? null : current));
    }, EPHEMERAL_ERROR_MS);
    return () => window.clearTimeout(timer);
  }, [error, isTokenError]);

  useEffect(() => {
    let active = true;
    getDiscordUser().then((profile) => {
      if (!profile.id) throw new Error('Discord account identity is unavailable');
      if (active) setDiscordId(profile.id);
    }).catch((err) => {
      if (!active) return;
      setError(discordTokenErrorMessage(err, t) || err?.message || 'Failed to verify Discord account');
      setIsLoading(false);
    });
    return () => { active = false; };
  }, [t]);

  const fetchQuestsList = useCallback(async (explicitRefresh = false) => {
    if (!storageKey) return;
    const cached = readRefreshCache<Quest[]>(storageKey);
    if (!explicitRefresh && Date.now() - cached.checkedAt < REFRESH_INTERVAL_MS) return;
    const now = Date.now();
    setIsLoading(cached.value === null);
    setIsRefreshing(explicitRefresh && cached.value !== null);
    setError(null);
    try {
      const res = await getQuests(true);
      const next = res.quests || [];
      setQuests(next);
      writeRefreshCache(storageKey, { checkedAt: now, value: next });
      setCheckedAt(now);
    } catch (err: any) {
      setError(discordTokenErrorMessage(err, t) || err?.message || 'Failed to load quests');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [storageKey, t]);

  useEffect(() => {
    if (!storageKey) return;
    setVisibleCount(QUESTS_PAGE_SIZE);
    const cached = readRefreshCache<Quest[]>(storageKey);
    setQuests(cached.value || []);
    setCheckedAt(cached.checkedAt);
    setIsLoading(cached.value === null && cached.checkedAt === 0);
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || activeProgress?.running) return;
    const remaining = Math.max(0, readRefreshCache<Quest[]>(storageKey).checkedAt + REFRESH_INTERVAL_MS - Date.now());
    if (remaining === 0) {
      void fetchQuestsList();
      return;
    }
    const timer = window.setTimeout(() => void fetchQuestsList(), remaining);
    return () => window.clearTimeout(timer);
  }, [storageKey, checkedAt, activeProgress?.running, fetchQuestsList]);

  const handleRefresh = async () => {
    setVisibleCount(QUESTS_PAGE_SIZE);
    setIsRefreshing(true);
    lastHandledProgressErrorKey = null;
    errorQuestIdRef.current = null;
    setError(null);
    try {
      const profile = await getDiscordUser(true);
      if (!profile.id) throw new Error('Discord account identity is unavailable');
      if (profile.id !== discordId) {
        const nextKey = cacheKey('quests', profile.id);
        clearRefreshCache(nextKey);
        setQuests([]);
        setIsLoading(true);
        setDiscordId(profile.id);
      } else {
        await fetchQuestsList(true);
      }
    } catch (err: any) {
      setError(discordTokenErrorMessage(err, t) || err?.message || 'Failed to refresh quests');
    } finally {
      setIsRefreshing(false);
    }
  };

  const applyProgressEvent = useCallback((event: QuestProgressEvent) => {
    if (cancellationRequested.current && event.running) return;
    if (!event.running && !event.status_text && !event.error) return;
    setActiveProgress(event);
    setIsTrackingProgress(event.running);
    if (event.error) {
      const key = `${event.quest_id || ''}:${event.error}`;
      if (lastHandledProgressErrorKey !== key) {
        lastHandledProgressErrorKey = key;
        errorQuestIdRef.current = event.quest_id || null;
        setError(event.error);
      }
    } else if (event.running || event.completed) {
      lastHandledProgressErrorKey = null;
      if (!errorQuestIdRef.current || !event.quest_id || errorQuestIdRef.current === event.quest_id) {
        errorQuestIdRef.current = null;
        setError((current) => {
          if (!current || current === t('discordTokenMissing') || current === t('discordTokenInvalid')) {
            return current;
          }
          return null;
        });
      }
    }
    if (event.quest_id && !event.estimated) {
      setQuests((current) => {
        const updated = current.map((quest) => quest.id === event.quest_id
          ? { ...quest, seconds_done: Math.max(quest.seconds_done, event.seconds_done),
              enrolled: true, completed: quest.completed || event.completed }
          : quest);
        if (storageKey && updated.some((quest, index) => quest !== current[index])) {
          const cached = readRefreshCache<Quest[]>(storageKey);
          writeRefreshCache(storageKey, { ...cached, value: updated });
        }
        return updated;
      });
    }
    if (!event.running) {
      setIsStartingQuestId(null);
      setIsStartingAll(false);
      setIsStopping(false);
    }
  }, [storageKey, t]);

  useEffect(() => subscribeQuestProgress(applyProgressEvent), [applyProgressEvent]);

  useEffect(() => {
    if (!discordId) return;
    let active = true;
    getQuestProgress().then((event) => {
      if (active) applyProgressEvent(event);
    }).catch(() => {});
    return () => { active = false; };
  }, [discordId, applyProgressEvent]);

  useEffect(() => {
    if (!isTrackingProgress) return;
    let inFlight = false;
    const timer = window.setInterval(async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        applyProgressEvent(await getQuestProgress());
      } catch {
        // Keep the last known state; the next poll can recover the stream.
      } finally {
        inFlight = false;
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isTrackingProgress, applyProgressEvent]);

  const handleStartSingleQuest = async (questId: string) => {
    const generation = ++startGeneration.current;
    cancellationRequested.current = false;
    lastHandledProgressErrorKey = null;
    errorQuestIdRef.current = null;
    const quest = quests.find((item) => item.id === questId);
    setIsStartingQuestId(questId);
    setActiveProgress({
      quest_id: questId, quest_name: quest?.name || '', task_type: quest?.task_type || '',
      seconds_done: 0, seconds_needed: 0, percent: 0,
      status_text: t('loadingDetails'), running: true, completed: false,
    });
    setError(null);
    try {
      await completeQuest(questId);
      if (generation !== startGeneration.current) return;
      setIsTrackingProgress(true);
      getQuestProgress().then(applyProgressEvent).catch(() => {});
    } catch (err: any) {
      if (generation !== startGeneration.current) return;
      setError(discordTokenErrorMessage(err, t) || err?.message || 'Failed to start quest');
      setIsTrackingProgress(false);
      setIsStartingQuestId(null);
      setActiveProgress(null);
    }
  };

  const handleStartAllQuests = async () => {
    const generation = ++startGeneration.current;
    cancellationRequested.current = false;
    lastHandledProgressErrorKey = null;
    errorQuestIdRef.current = null;
    setIsStartingAll(true);
    setActiveProgress({
      quest_id: '', quest_name: '', task_type: '', seconds_done: 0, seconds_needed: 0,
      percent: 0, status_text: t('loadingDetails'), running: true, completed: false,
    });
    setError(null);
    try {
      await completeAllQuests();
      if (generation !== startGeneration.current) return;
      setIsTrackingProgress(true);
      getQuestProgress().then(applyProgressEvent).catch(() => {});
    } catch (err: any) {
      if (generation !== startGeneration.current) return;
      setError(discordTokenErrorMessage(err, t) || err?.message || 'Failed to start all quests');
      setIsTrackingProgress(false);
      setIsStartingAll(false);
      setActiveProgress(null);
    }
  };

  const handleStopQuest = async () => {
    ++startGeneration.current;
    cancellationRequested.current = true;
    lastHandledProgressErrorKey = null;
    errorQuestIdRef.current = null;
    setIsStopping(true);
    setIsTrackingProgress(false);
    setIsStartingQuestId(null);
    setIsStartingAll(false);
    setActiveProgress(null);
    if (!isTokenError) setError(null);
    try {
      await cancelQuest();
    } catch (err: any) {
      cancellationRequested.current = false;
      setError(err?.message || 'Failed to stop quest');
      getQuestProgress().then(applyProgressEvent).catch(() => {});
    } finally {
      setIsStopping(false);
    }
  };

  const completableQuests = quests.filter((q) => q.completable && !q.completed);
  const isAnyRunning = activeProgress?.running ?? false;

  const sortedQuests = useMemo(() => sortQuestsByRecency(quests), [quests]);
  const visibleQuests = useMemo(() => sortedQuests.slice(0, visibleCount), [sortedQuests, visibleCount]);
  const hasMore = visibleCount < sortedQuests.length;

  return (
    <div className="quests-view">
      <div className="view-header-row">
        <div>
          <h1 className="view-title">{t('questsTitle')}</h1>
          <p className="view-subtitle">{t('questsSubtitle')}</p>
        </div>

        <div className="view-header-actions">
          <Button
            variant="ghost"
            onClick={handleRefresh}
            disabled={isLoading || isRefreshing || isAnyRunning}
            title={t('refreshQuests')}
          >
            <span className={isRefreshing ? 'refresh-icon is-spinning' : 'refresh-icon'}>
              <IconRefresh size={16} />
            </span>
            <span>{t('refreshQuests')}</span>
          </Button>

          {completableQuests.length > 0 && (
            <Button
              variant="primary"
              onClick={handleStartAllQuests}
              disabled={isAnyRunning || isStartingAll || isLoading || isRefreshing || isTokenError}
            >
              <IconSparkles size={16} />
              <span>{isStartingAll ? t('running') : t('completeAll')}</span>
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="auth-error-banner" role="alert" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div className="auth-error-banner-row">
            <div className="auth-error-banner-text">{error}</div>
            {!isTokenError && (
              <button
                type="button"
                className="auth-error-banner-dismiss"
                onClick={() => {
                  errorQuestIdRef.current = null;
                  setError(null);
                }}
                aria-label={t('close')}
              >
                ×
              </button>
            )}
          </div>
          {isTokenError && (
            <Button
              variant="primary"
              onClick={() => setIsLoginModalOpen(true)}
              style={{ alignSelf: 'flex-start' }}
            >
              <IconDiscord size={16} />
              <span>{t('connectDiscord')}</span>
            </Button>
          )}
        </div>
      )}

      {isRefreshing && <p className="refresh-status" role="status">{t('loadingDetails')}</p>}

      {/* ── Active Progress Widget ── */}
      {isAnyRunning && activeProgress && (
        <ProgressBar
          questName={activeProgress.quest_name}
          taskType={activeProgress.task_type}
          secondsDone={activeProgress.seconds_done}
          secondsNeeded={activeProgress.seconds_needed}
          percent={activeProgress.percent}
          estimated={activeProgress.estimated}
          subtext={activeProgress.status_text}
          onStop={handleStopQuest}
          isStopping={isStopping}
        />
      )}

      {/* ── Quests List or Empty State ── */}
      {isLoading ? (
        <div className="quests-loading-state">
          <div className="pulse-indicator" aria-hidden="true" />
          <p>{t('loadingDetails')}</p>
        </div>
      ) : quests.length === 0 ? (
        <div className="no-quests-card">
          <div className="no-quests-icon tone-purple">
            <IconSparkles size={32} />
          </div>
          <h2 className="no-quests-title">{t('noQuestsFound')}</h2>
          <p className="no-quests-desc">{t('noQuestsDescription')}</p>
          <Button variant="secondary" onClick={handleRefresh} disabled={isRefreshing}>
            {t('refreshQuests')}
          </Button>
        </div>
      ) : (
        <>
          <div className="quests-grid">
            {visibleQuests.map((quest) => {
              const isThisRunning = isAnyRunning && activeProgress?.quest_id === quest.id;
              const canComplete = quest.completable && !quest.completed;

              return (
                <div
                  key={quest.id}
                  className={`quest-card${quest.completed ? ' is-completed' : ''}${isThisRunning ? ' is-active' : ''}`}
                >
                  {quest.hero_url && (
                    <div
                      className="quest-hero-banner"
                      style={{
                        backgroundImage: `url(${quest.hero_url})`,
                        backgroundColor: quest.colors?.primary || '#4752c4',
                      }}
                    />
                  )}

                  <div className="quest-card-body">
                    <div className="quest-card-top">
                      <span className="quest-task-type">{formatQuestType(quest.task_type, t)}</span>
                      {quest.orb_quantity && (
                        <span className="quest-reward-pill">
                          {t('rewardBadge', { count: quest.orb_quantity })}
                        </span>
                      )}
                    </div>

                    <h3 className="quest-title">{quest.name}</h3>
                    <p className="quest-game-title">{quest.game_title}</p>

                    <div className="quest-card-footer">
                      {quest.completed ? (
                        <div className="quest-status-completed">
                          <IconCheckCircle size={18} />
                          <span>{t('questCompleted')}</span>
                        </div>
                      ) : (
                        <Button
                          variant={canComplete ? 'primary' : 'secondary'}
                          onClick={() => handleStartSingleQuest(quest.id)}
                          disabled={!canComplete || isAnyRunning || isRefreshing || isTokenError || isStartingQuestId === quest.id}
                          className="quest-action-btn"
                        >
                          <IconPlay size={14} />
                          <span>
                            {isThisRunning
                              ? t('running')
                              : isStartingQuestId === quest.id
                              ? t('running')
                              : t('completeQuest')}
                          </span>
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {hasMore && (
            <div className="quests-pagination-container">
              <p className="quests-pagination-status">
                {t('showingQuestsCount', { count: visibleQuests.length, total: sortedQuests.length })}
              </p>
              <Button
                variant="secondary"
                onClick={() => setVisibleCount((prev) => prev + QUESTS_PAGE_SIZE)}
                className="quests-load-more-btn"
              >
                {t('loadMoreQuests')}
              </Button>
            </div>
          )}
        </>
      )}

      <DiscordLoginModal
        isOpen={isLoginModalOpen}
        onClose={() => setIsLoginModalOpen(false)}
        onSuccess={() => {
          setVisibleCount(QUESTS_PAGE_SIZE);
          setIsLoading(true);
          getDiscordUser(true)
            .then((profile) => {
              if (profile?.id) {
                setDiscordId(profile.id);
                clearRefreshCache(cacheKey('quests', profile.id));
              }
              setError(null);
              void fetchQuestsList(true);
            })
            .catch(() => {});
        }}
      />
    </div>
  );
};
