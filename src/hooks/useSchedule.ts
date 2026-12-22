import { useCallback, useEffect, useState } from 'react';
import {
  DEFAULT_SCHEDULING_CONFIG,
  type CalendarConnectionSummary,
  type CalendarProviderReadiness,
  type ExternalCalendarEvent,
  type PublicationScheduleSlot,
  type SchedulingConfig,
} from '../types/calendar';
import {
  createScheduleSlot,
  deleteScheduleSlot,
  fetchCalendarConnections,
  fetchExternalCalendarEvents,
  fetchScheduleSlots,
  markTopicSchedulePublished,
  resolveCalendarConflictApi,
  updateScheduleSlot,
  type CreateScheduleInput,
  type UpdateScheduleInput,
} from '../utils/calendarApi';

export interface UseScheduleState {
  slots: PublicationScheduleSlot[];
  config: SchedulingConfig;
  connections: CalendarConnectionSummary[];
  providerReadiness: CalendarProviderReadiness;
  externalEvents: ExternalCalendarEvent[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  refreshExternalEvents: (range?: { from?: string; to?: string }) => Promise<void>;
  createSlot: (input: CreateScheduleInput) => Promise<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }>;
  updateSlot: (id: string, patch: UpdateScheduleInput) => Promise<{ slot: PublicationScheduleSlot; blackoutWarning: string | null }>;
  removeSlot: (id: string) => Promise<void>;
  markTopicPublished: (topicId: number, publishedAt?: string) => Promise<void>;
  resolveConflict: (scheduleId: string, resolution: 'keep_studio' | 'accept_calendar') => Promise<void>;
}

export function useSchedule(enabled = true): UseScheduleState {
  const [slots, setSlots] = useState<PublicationScheduleSlot[]>([]);
  const [config, setConfig] = useState<SchedulingConfig>(DEFAULT_SCHEDULING_CONFIG);
  const [connections, setConnections] = useState<CalendarConnectionSummary[]>([]);
  const [providerReadiness, setProviderReadiness] = useState<CalendarProviderReadiness>({ google: false, outlook: false });
  const [externalEvents, setExternalEvents] = useState<ExternalCalendarEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshExternalEvents = useCallback(async (range?: { from?: string; to?: string }) => {
    if (!enabled) return;
    try {
      const { events } = await fetchExternalCalendarEvents(range);
      setExternalEvents(events);
    } catch {
      // Non-fatal overlay refresh
    }
  }, [enabled]);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    setError(null);
    try {
      const [schedRes, connRes, extRes] = await Promise.all([
        fetchScheduleSlots(),
        fetchCalendarConnections(),
        fetchExternalCalendarEvents(),
      ]);
      setSlots(schedRes.slots);
      setConfig(schedRes.config);
      setConnections(connRes.connections);
      setProviderReadiness(connRes.providerReadiness);
      setExternalEvents(extRes.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load publication schedule.');
    } finally {
      setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const createSlot = useCallback(async (input: CreateScheduleInput) => {
    const result = await createScheduleSlot(input);
    setSlots((prev) => {
      const idx = prev.findIndex((s) => s.id === result.slot.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = result.slot;
        return next;
      }
      return [...prev, result.slot].sort((a, b) => a.estimatedPublishAt.localeCompare(b.estimatedPublishAt));
    });
    return result;
  }, []);

  const updateSlot = useCallback(async (id: string, patch: UpdateScheduleInput) => {
    const result = await updateScheduleSlot(id, patch);
    setSlots((prev) =>
      prev
        .map((s) => (s.id === id ? result.slot : s))
        .sort((a, b) => a.estimatedPublishAt.localeCompare(b.estimatedPublishAt)),
    );
    return result;
  }, []);

  const removeSlot = useCallback(async (id: string) => {
    await deleteScheduleSlot(id);
    setSlots((prev) => prev.filter((s) => s.id !== id));
  }, []);

  const markTopicPublished = useCallback(async (topicId: number, publishedAt?: string) => {
    await markTopicSchedulePublished(topicId, publishedAt);
    await refresh();
  }, [refresh]);

  const resolveConflict = useCallback(async (scheduleId: string, resolution: 'keep_studio' | 'accept_calendar') => {
    const res = await resolveCalendarConflictApi(scheduleId, resolution);
    if (res.slot) {
      setSlots((prev) => prev.map((s) => (s.id === scheduleId ? res.slot! : s)));
    } else {
      await refresh();
    }
  }, [refresh]);

  return {
    slots,
    config,
    connections,
    providerReadiness,
    externalEvents,
    loading,
    error,
    refresh,
    refreshExternalEvents,
    createSlot,
    updateSlot,
    removeSlot,
    markTopicPublished,
    resolveConflict,
  };
}
