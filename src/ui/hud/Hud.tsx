import type { JSX, Ref } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { passengerHintKey } from './passengerHint';
import { netEarningsView } from './netEarnings';
import { t, localDigits } from '../i18n';
import {
  hudSignal,
  minimapCanvasSignal,
  rideWaitSignal,
  cancelRideWait,
  settingsSignal,
  onRefuelCallback,
  onFuelRescueCallback,
  onChargePhoneCallback,
  onRecoverBikeCallback,
  onToggleCameraCallback,
  phoneSignal,
  screenSignal,
  garageSignal,
  journalSignal,
  karmaPanelSignal,
  uiSheetSignal,
  togglePanel,
  type HudState,
  type HudPassengerInfo,
  type HudNavigationTurn,
  type HudMissionInfo,
} from '../store';
import { CharacterPortrait } from '../components';
import {
  IconCamera,
  IconChat,
  IconFuel,
  IconFullscreen,
  IconMap,
  IconMapPin,
  IconMotorcycle,
  IconPhone,
  IconScroll,
  IconShield,
  IconSliders,
  IconStar,
  IconTurnLeft,
  IconTurnRight,
  IconTurnStraight,
  IconTurnUTurn,
  IconUser,
  IconWarning,
  IconWrench,
} from '../components/icons';
import type { PassengerStatus, TripState } from '../../core/types';
import { BALANCE } from '../../config/balance';
import { getActiveControlsBindings } from '../gamepadNav';
import { isTouchDevice } from '../touch/TouchActions';

export type { HudState, HudPassengerInfo, HudNavigationTurn, HudMissionInfo };

function TurnDirectionIcon({ direction, size = 18 }: { direction: string; size?: number }): JSX.Element {
  let icon: JSX.Element;
  switch (direction) {
    case 'left':
      icon = <IconTurnLeft size={size} color="var(--info-sky, #38BDF8)" />;
      break;
    case 'right':
      icon = <IconTurnRight size={size} color="var(--info-sky, #38BDF8)" />;
      break;
    case 'uturn':
      icon = <IconTurnUTurn size={size} color="var(--dhaka-amber, #F59E0B)" />;
      break;
    default:
      icon = <IconTurnStraight size={size} color="var(--info-sky, #38BDF8)" />;
      break;
  }
  return (
    <span
      data-testid="hud-turn-icon"
      data-direction={direction}
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
    >
      {icon}
    </span>
  );
}

function moodMeta(mood: number | undefined): { key: string; color: string } {
  if (mood === undefined) return { key: 'hud.mood.neutral', color: 'var(--info-sky, #38BDF8)' };
  if (mood >= 0.7) return { key: 'hud.mood.happy', color: 'var(--uthao-green, #22C55E)' };
  if (mood >= 0.35) return { key: 'hud.mood.neutral', color: 'var(--info-sky, #38BDF8)' };
  if (mood >= 0.15) return { key: 'hud.mood.tense', color: 'var(--dhaka-amber, #F59E0B)' };
  return { key: 'hud.mood.angry', color: 'var(--danger-red, #EF4444)' };
}

function conditionColor(pct: number): string {
  if (pct >= 70) return 'var(--uthao-green, #22C55E)';
  if (pct >= BALANCE.WEAR.warnBelow) return 'var(--dhaka-amber, #F59E0B)';
  return 'var(--danger-red, #EF4444)';
}

function rideStatusMeta(
  tripState?: TripState,
  passengerStatus?: PassengerStatus | 'None'
): { key: string; color: string } {
  const effective: TripState | undefined =
    tripState ??
    (passengerStatus === 'Offered'
      ? 'RequestAvailable'
      : passengerStatus === 'Negotiating'
        ? 'Negotiating'
        : passengerStatus === 'Accepted'
          ? 'Accepted'
          : passengerStatus === 'RiderEnRoute'
            ? 'EnRouteToPickup'
            : passengerStatus === 'AtPickup'
              ? 'PassengerOnboard'
              : passengerStatus === 'OnTrip'
                ? 'EnRouteToDestination'
                : passengerStatus === 'AtDestination' || passengerStatus === 'Disputed'
                  ? 'Completing'
                  : passengerStatus === 'Completed'
                    ? 'Completed'
                    : passengerStatus === 'Cancelled' || passengerStatus === 'AbandonedForSafety'
                      ? 'Cancelled'
                      : passengerStatus === 'Declined'
                        ? 'Declined'
                        : passengerStatus === 'NoShow'
                          ? 'NoShow'
                          : passengerStatus === 'Failed'
                            ? 'Failed'
                            : undefined);
  switch (effective) {
    case 'RequestAvailable':
      return { key: 'hud.ride_status.request_available', color: 'var(--dhaka-amber, #F59E0B)' };
    case 'Negotiating':
      return { key: 'hud.ride_status.negotiating', color: 'var(--dhaka-amber, #F59E0B)' };
    case 'Accepted':
      return { key: 'hud.ride_status.accepted', color: 'var(--uthao-green, #22C55E)' };
    case 'EnRouteToPickup':
      return { key: 'hud.ride_status.en_route_pickup', color: 'var(--info-sky, #38BDF8)' };
    case 'PassengerOnboard':
      return { key: 'hud.ride_status.passenger_onboard', color: 'var(--uthao-green, #22C55E)' };
    case 'EnRouteToDestination':
      return { key: 'hud.ride_status.en_route_destination', color: 'var(--uthao-green, #22C55E)' };
    case 'Completing':
      return { key: 'hud.ride_status.completing', color: 'var(--info-sky, #38BDF8)' };
    case 'Completed':
      return { key: 'hud.ride_status.completed', color: 'var(--uthao-green, #22C55E)' };
    case 'Declined':
      return { key: 'hud.ride_status.declined', color: 'var(--text-muted, #94A3B8)' };
    case 'Cancelled':
      return { key: 'hud.ride_status.cancelled', color: 'var(--danger-red, #EF4444)' };
    case 'NoShow':
      return { key: 'hud.ride_status.no_show', color: 'var(--danger-red, #EF4444)' };
    case 'Failed':
      return { key: 'hud.ride_status.failed', color: 'var(--danger-red, #EF4444)' };
    case 'EmergencyInterrupted':
      return { key: 'hud.ride_status.emergency', color: 'var(--danger-red, #EF4444)' };
    default:
      return { key: 'hud.ride_status.idle', color: 'var(--text-muted, #94A3B8)' };
  }
}

async function handleToggleFullscreenAndLock(): Promise<void> {
  try {
    if (typeof document === 'undefined') return;
    if (!document.fullscreenElement) {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
      try {
        if (typeof screen !== 'undefined' && 'orientation' in screen && screen.orientation) {
          await (screen.orientation as unknown as { lock: (mode: string) => Promise<void> }).lock('landscape');
        }
      } catch {
        // screen orientation lock optional or rejected on unsupported platforms
      }
    } else {
      if (document.exitFullscreen) {
        await document.exitFullscreen();
      }
    }
  } catch {
    // fullscreen request optional
  }
}

const quickBtnStyle = {
  pointerEvents: 'auto' as const,
  background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
  border: '1px solid var(--border-strong, rgba(148, 163, 184, 0.35))',
  borderRadius: '10px',
  color: 'var(--text-primary, #F8FAFC)',
  padding: '6px 10px',
  fontSize: '12px',
  fontWeight: 700,
  cursor: 'pointer',
  minHeight: '36px',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  whiteSpace: 'nowrap' as const,
};

function keyBadgeText(code?: string): string {
  if (!code) return '';
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
}

const kbdBadgeStyle = {
  fontSize: '10px',
  fontWeight: 800,
  padding: '1px 5px',
  borderRadius: '4px',
  background: 'rgba(148, 163, 184, 0.16)',
  color: '#cbd5e1',
  fontFamily: 'var(--font-mono)',
};

/** Renders contextual fuel/charge alerts and quick actions (refuel, rescue, charge, recover bike). */
function QuickActions({ state, compact = false }: { state: HudState; compact?: boolean }): JSX.Element {
  const canRescue = state.fuelL < BALANCE.FUEL.rescueBelowL;
  const canRefuel = !!state.nearStation && state.fuelL < state.fuelMaxL - 0.5;
  const worn = (state.conditionPct ?? 100) < BALANCE.WEAR.warnBelow;
  const canCharge = !!state.chargeSpot;
  const showRecover = state.canRecoverBike !== false;
  const isTouch = isTouchDevice();
  const phoneState = phoneSignal.value;
  const hasUnreadPhone = Boolean(phoneState.incomingRequest) || (phoneState.unreadCount ?? 0) > 0;
  const kb = getActiveControlsBindings().keyboard;

  return (
    <div
      data-testid="hud-quick-actions"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '4px',
        pointerEvents: 'none',
      }}
    >
      {(canRescue || worn) && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
          {canRescue && (
            <div data-testid="hud-fuel-empty" style={{ color: 'var(--danger-red, #EF4444)', fontSize: '12px', fontWeight: 700, background: 'var(--surface-panel)', padding: '2px 8px', borderRadius: '6px' }}>
              {t('hud.fuel_empty')}
            </div>
          )}
          {worn && (
            <div data-testid="hud-bike-warn" style={{ color: 'var(--dhaka-amber, #F59E0B)', fontSize: '12px', fontWeight: 700, background: 'var(--surface-panel)', padding: '2px 8px', borderRadius: '6px' }}>
              {t('hud.bike_warn')}
            </div>
          )}
        </div>
      )}
      <div
        data-testid="hud-fuel-actions"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'center',
          gap: '6px',
        }}
      >
        {canRefuel && (
          <button type="button" data-testid="hud-btn-refuel" style={quickBtnStyle} onClick={() => onRefuelCallback?.()}>
            <IconFuel size={14} color="var(--uthao-green, #22C55E)" />
            <span>{t('hud.refuel')}</span>
          </button>
        )}
        {canCharge && (
          <button
            type="button"
            data-testid="hud-btn-charge-phone"
            style={quickBtnStyle}
            onClick={() => onChargePhoneCallback?.(state.chargeSpot!)}
          >
            <span>{t('hud.charge_phone')}</span>
          </button>
        )}
        {canRescue && (
          <button type="button" data-testid="hud-btn-fuel-rescue" style={quickBtnStyle} onClick={() => onFuelRescueCallback?.()}>
            <IconWarning size={14} color="var(--danger-red, #EF4444)" />
            <span>{t('hud.fuel_rescue', { cost: localDigits(BALANCE.FUEL.rescue.cost), min: localDigits(BALANCE.FUEL.rescue.waitMin) })}</span>
          </button>
        )}
        {!isTouch && (
          <div
            data-testid="hud-shortcut-bar"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              justifyContent: 'center',
              gap: '5px',
              background: 'rgba(15, 23, 42, 0.78)',
              border: '1px solid rgba(148, 163, 184, 0.2)',
              borderRadius: '10px',
              padding: '3px 5px',
              backdropFilter: 'blur(8px)',
              pointerEvents: 'auto',
            }}
          >
            <button
              type="button"
              data-testid="hud-shortcut-camera"
              onClick={() => onToggleCameraCallback?.()}
              style={{
                ...quickBtnStyle,
                minHeight: '28px',
                padding: '3px 8px',
                fontSize: '11px',
                borderRadius: '7px',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                background: state.isFirstPerson ? 'rgba(56, 189, 248, 0.18)' : 'rgba(30, 41, 59, 0.75)',
              }}
              title={t('hud.camera')}
              aria-label={t('hud.camera')}
            >
              <IconCamera size={12} color="var(--info-sky, #38BDF8)" />
              <span style={kbdBadgeStyle}>{keyBadgeText(kb.camera[0])}</span>
            </button>
            <button
              type="button"
              data-testid="hud-shortcut-phone"
              onClick={() => {
                phoneSignal.value = { ...phoneSignal.value, open: !phoneSignal.value.open };
              }}
              style={{
                ...quickBtnStyle,
                minHeight: '28px',
                padding: '3px 8px',
                fontSize: '11px',
                borderRadius: '7px',
                border: hasUnreadPhone
                  ? '1px solid rgba(34, 197, 94, 0.7)'
                  : '1px solid rgba(148, 163, 184, 0.22)',
                background: hasUnreadPhone ? 'rgba(34, 197, 94, 0.16)' : 'rgba(30, 41, 59, 0.75)',
              }}
              title={t('phone.title')}
            >
              <IconPhone size={12} color={hasUnreadPhone ? '#22c55e' : '#38bdf8'} />
              <span style={kbdBadgeStyle}>{keyBadgeText(kb.phone[0])}</span>
              {hasUnreadPhone && (
                <span
                  style={{
                    background: '#22c55e',
                    color: '#0f172a',
                    fontSize: '10px',
                    fontWeight: 800,
                    borderRadius: '999px',
                    padding: '0 5px',
                    lineHeight: '15px',
                  }}
                >
                  {localDigits(
                    phoneState.requestQueue?.length || phoneState.unreadCount || 1
                  )}
                </span>
              )}
            </button>
            <button
              type="button"
              data-testid="hud-shortcut-map"
              onClick={() => {
                screenSignal.value = screenSignal.value === 'map' ? 'game' : 'map';
              }}
              style={{
                ...quickBtnStyle,
                minHeight: '28px',
                padding: '3px 8px',
                fontSize: '11px',
                borderRadius: '7px',
                border: '1px solid rgba(148, 163, 184, 0.22)',
                background: 'rgba(30, 41, 59, 0.75)',
              }}
              title={t('map.title')}
            >
              <IconMap size={12} color="#f59e0b" />
              <span style={kbdBadgeStyle}>{keyBadgeText(kb.map[0])}</span>
            </button>
            {!compact && (
              <>
                <button
                  type="button"
                  data-testid="hud-shortcut-garage"
                  onClick={() => {
                    garageSignal.value = { ...garageSignal.value, open: !garageSignal.value.open };
                  }}
                  style={{
                    ...quickBtnStyle,
                    minHeight: '28px',
                    padding: '3px 8px',
                    fontSize: '11px',
                    borderRadius: '7px',
                    border: '1px solid rgba(148, 163, 184, 0.22)',
                    background: 'rgba(30, 41, 59, 0.75)',
                  }}
                  title={t('garage.title')}
                >
                  <IconWrench size={12} color="#34d399" />
                  <span style={kbdBadgeStyle}>{keyBadgeText(kb.garage[0])}</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-shortcut-journal"
                  onClick={() => {
                    togglePanel(journalSignal);
                  }}
                  style={{
                    ...quickBtnStyle,
                    minHeight: '28px',
                    padding: '3px 8px',
                    fontSize: '11px',
                    borderRadius: '7px',
                    border: '1px solid rgba(148, 163, 184, 0.22)',
                    background: 'rgba(30, 41, 59, 0.75)',
                  }}
                  title={t('journal.title')}
                >
                  <IconScroll size={12} color="#a78bfa" />
                  <span style={kbdBadgeStyle}>{keyBadgeText(kb.journal[0])}</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-shortcut-karma"
                  onClick={() => {
                    togglePanel(karmaPanelSignal);
                  }}
                  style={{
                    ...quickBtnStyle,
                    minHeight: '28px',
                    padding: '3px 8px',
                    fontSize: '11px',
                    borderRadius: '7px',
                    border: '1px solid rgba(148, 163, 184, 0.22)',
                    background: 'rgba(30, 41, 59, 0.75)',
                  }}
                  title={t('karma.title')}
                >
                  <IconShield size={12} color="#fbbf24" />
                  <span style={kbdBadgeStyle}>{keyBadgeText(kb.karma[0])}</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-shortcut-ui-sheet"
                  onClick={() => {
                    togglePanel(uiSheetSignal);
                  }}
                  style={{
                    ...quickBtnStyle,
                    minHeight: '28px',
                    padding: '3px 8px',
                    fontSize: '11px',
                    borderRadius: '7px',
                    border: '1px solid rgba(148, 163, 184, 0.22)',
                    background: 'rgba(30, 41, 59, 0.75)',
                  }}
                  title={t('settings.controls.action.uiSheet')}
                >
                  <IconSliders size={12} color="#38bdf8" />
                  <span style={kbdBadgeStyle}>{keyBadgeText(kb.uiSheet[0])}</span>
                </button>
              </>
            )}
          </div>
        )}
        {showRecover && (
          <button
            type="button"
            data-testid="hud-btn-recover-bike"
            style={{
              ...quickBtnStyle,
              padding: compact ? '4px 8px' : '4px 9px',
              minHeight: isTouch ? '44px' : '30px',
              minWidth: isTouch ? '44px' : undefined,
              fontSize: '11px',
              color: '#94a3b8',
              background: 'rgba(15, 23, 42, 0.75)',
              border: '1px solid rgba(148, 163, 184, 0.22)',
            }}
            onClick={() => onRecoverBikeCallback?.()}
          >
            <IconWrench size={12} color="var(--info-sky, #38BDF8)" />
            <span>{t('hud.recover_bike')}</span>
          </button>
        )}
      </div>
    </div>
  );
}

function DistrictBadge({ districtName, districtId }: { districtName?: string; districtId?: string }): JSX.Element {
  const label = districtName || t(`district.${districtId ?? 'mirpara'}`);
  return (
    <div
      data-testid="hud-district"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '5px',
        background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
        border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))',
        borderRadius: 'var(--radius-pill, 9999px)',
        padding: '4px 10px',
        fontSize: '12px',
        fontWeight: 700,
        color: 'var(--text-primary, #F8FAFC)',
        backdropFilter: 'blur(8px)',
        boxShadow: '0 4px 10px rgba(0, 0, 0, 0.35)',
        alignSelf: 'flex-start',
      }}
    >
      <IconMapPin size={13} color="var(--uthao-green, #22C55E)" />
      <span>{label}</span>
    </div>
  );
}

function ConditionMeter({ conditionPct, compact = false }: { conditionPct: number; compact?: boolean }): JSX.Element {
  const clamped = Math.max(0, Math.min(100, Math.round(conditionPct)));
  const color = conditionColor(clamped);
  return (
    <div style={{ width: '100%', minWidth: compact ? '76px' : undefined }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '6px',
          fontSize: compact ? '11px' : '12px',
          color: clamped < BALANCE.WEAR.warnBelow ? 'var(--dhaka-amber, #F59E0B)' : 'var(--text-muted, #94A3B8)',
          fontWeight: 700,
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          <IconWrench size={12} color={color} />
          {t('hud.condition')}
        </span>
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{localDigits(clamped)}%</span>
      </div>
      <div
        role="progressbar"
        aria-label={t('hud.condition')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={clamped}
        style={{
          height: compact ? '5px' : '6px',
          width: '100%',
          background: 'rgba(255, 255, 255, 0.15)',
          borderRadius: '4px',
          overflow: 'hidden',
          marginTop: '3px',
        }}
      >
        <div
          data-testid="hud-condition-bar"
          style={{
            height: '100%',
            width: `${clamped}%`,
            background: color,
            transition: 'width 0.25s ease',
          }}
        />
      </div>
    </div>
  );
}

function ObjectivePill({
  state,
  compact = false,
  topOffsetPx = 0,
}: {
  state: HudState;
  compact?: boolean;
  topOffsetPx?: number;
}): JSX.Element {
  const statusInfo = rideStatusMeta(state.tripState, state.passengerStatus?.status);
  return (
    <div
      data-testid="hud-objective-pill"
      style={{
        alignSelf: 'center',
        marginTop: topOffsetPx > 0 ? `${topOffsetPx}px` : undefined,
        background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
        border: '1px solid var(--uthao-green-border, rgba(34, 197, 94, 0.45))',
        borderRadius: state.activeMission || (state.activeSideMissions?.length ?? 0) > 0 || state.roadEventAlert ? '14px' : 'var(--radius-pill, 9999px)',
        padding: compact ? '6px 14px' : '7px 16px',
        color: 'var(--text-primary, #F8FAFC)',
        boxShadow: 'var(--hud-glass-shadow, 0 6px 20px rgba(0, 0, 0, 0.45))',
        textAlign: 'center',
        backdropFilter: 'blur(8px)',
        maxWidth: compact ? '320px' : '380px',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', flexWrap: 'wrap' }}>
        <span
          style={{
            fontSize: '11px',
            textTransform: 'uppercase',
            letterSpacing: '0.8px',
            color: 'var(--uthao-green, #22C55E)',
            fontWeight: 800,
          }}
        >
          {t('hud.objective')}
        </span>
        <span
          data-testid="hud-ride-status"
          style={{
            fontSize: '10px',
            fontWeight: 800,
            color: statusInfo.color,
            background: 'rgba(15, 23, 42, 0.72)',
            border: `1px solid ${statusInfo.color}`,
            padding: '1px 7px',
            borderRadius: '9999px',
            whiteSpace: 'nowrap',
          }}
        >
          {t(statusInfo.key)}
        </span>
        <span id="hud-objective" style={{ fontSize: compact ? '13px' : '14px', fontWeight: 700, lineHeight: 1.25 }}>
          {state.objectiveText}
        </span>
        {state.fare !== undefined && (
          <span
            data-testid="hud-fare"
            style={{
              fontSize: '12px',
              color: 'var(--dhaka-amber, #F59E0B)',
              background: 'var(--dhaka-amber-dim, rgba(245, 158, 11, 0.2))',
              padding: '1px 8px',
              borderRadius: '9999px',
              fontWeight: 800,
            }}
          >
            ৳{localDigits(state.fare)}
          </span>
        )}
      </div>

      {!compact && state.activeMission && (
        <div
          data-testid="hud-active-mission"
          style={{
            marginTop: '4px',
            paddingTop: '4px',
            borderTop: '1px solid rgba(255, 255, 255, 0.12)',
            fontSize: '12px',
            color: 'var(--text-secondary, #CBD5E1)',
            display: 'flex',
            flexDirection: 'column',
            gap: '2px',
          }}
        >
          <div style={{ color: 'var(--info-sky, #38BDF8)', fontWeight: 700 }}>
            {t(state.activeMission.titleKey)}
          </div>
          <div>
            {t(state.activeMission.objectiveDescKey)} ({localDigits(state.activeMission.progress)}/{localDigits(state.activeMission.target)})
            {state.activeMission.targetDistM !== undefined && (
              <span style={{ color: 'var(--dhaka-amber, #F59E0B)', marginLeft: '6px', fontWeight: 700 }}>
                • {localDigits(Math.round(state.activeMission.targetDistM))}m
              </span>
            )}
          </div>
        </div>
      )}

      {!compact && state.activeSideMissions && state.activeSideMissions.length > 0 && (
        <div
          data-testid="hud-active-side-missions"
          style={{
            marginTop: '4px',
            paddingTop: '4px',
            borderTop: '1px solid rgba(255, 255, 255, 0.12)',
            fontSize: '11px',
            color: 'var(--text-secondary, #CBD5E1)',
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
          }}
        >
          {state.activeSideMissions.map((sm) => (
            <div
              key={sm.id ?? sm.titleKey}
              data-testid={sm.id ? `hud-side-mission-${sm.id}` : 'hud-side-mission'}
            >
              <div style={{ color: 'var(--dhaka-amber, #F59E0B)', fontWeight: 700 }}>
                {t(sm.titleKey)}
              </div>
              <div>
                {t(sm.objectiveDescKey)} ({localDigits(sm.progress)}/{localDigits(sm.target)})
                {sm.targetDistM !== undefined && (
                  <span style={{ color: 'var(--info-sky, #38BDF8)', marginLeft: '6px', fontWeight: 700 }}>
                    • {localDigits(Math.round(sm.targetDistM))}m
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {state.roadEventAlert && (
        <div
          data-testid="hud-road-event"
          style={{
            marginTop: '4px',
            padding: '3px 8px',
            borderRadius: '8px',
            background: 'var(--dhaka-amber-dim, rgba(245, 158, 11, 0.2))',
            border: '1px solid var(--dhaka-amber-border, rgba(245, 158, 11, 0.45))',
            color: '#fde68a',
            fontSize: '11px',
            fontWeight: 700,
          }}
        >
          {t('hud.road_event')}: {state.roadEventAlert.title}
        </div>
      )}
    </div>
  );
}

function DialogueSubtitleBubble({ subtitle }: { subtitle: NonNullable<HudState['dialogueSubtitle']> }): JSX.Element {
  return (
    <div
      data-testid="hud-dialogue-subtitle"
      style={{
        alignSelf: 'center',
        marginBottom: '10px',
        background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
        border: '1px solid var(--info-sky-border, rgba(56, 189, 248, 0.42))',
        borderRadius: '16px',
        padding: '8px 16px',
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        boxShadow: '0 8px 24px rgba(0, 0, 0, 0.6)',
        maxWidth: '620px',
        pointerEvents: 'auto',
        backdropFilter: 'blur(10px)',
      }}
    >
      <IconChat size={18} color="var(--info-sky, #38BDF8)" />
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {subtitle.speaker && (
          <span style={{ fontSize: '12px', color: 'var(--info-sky, #38BDF8)', fontWeight: 800 }}>
            {t(subtitle.speaker)}
          </span>
        )}
        <span
          style={{
            fontSize: settingsSignal.value.subtitlesSize === 'large' ? '18px' : '15px',
            color: 'var(--text-primary, #F8FAFC)',
            fontWeight: 600,
          }}
        >
          {subtitle.text}
        </span>
      </div>
    </div>
  );
}

function PassengerChip({
  state,
  compact = false,
  maxWidth,
}: {
  state: HudState;
  compact?: boolean;
  maxWidth?: string;
}): JSX.Element {
  const moodInfo = moodMeta(state.passengerStatus?.mood);
  const hasActivePassenger = Boolean(state.passengerStatus?.name || state.passengerStatus?.status === 'OnTrip');
  const displayName =
    state.passengerStatus?.name ||
    (state.passengerStatus?.status === 'OnTrip' ? t('hud.passenger.on_bike') : t('hud.passenger.waiting'));

  return (
    <div
      data-testid="hud-passenger-status"
      style={{
        background: 'var(--surface-panel, rgba(15, 23, 42, 0.9))',
        border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))',
        backdropFilter: 'blur(8px)',
        borderRadius: '14px',
        padding: compact ? '6px 10px' : '10px 16px',
        display: 'flex',
        alignItems: 'center',
        gap: compact ? '8px' : '10px',
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
        maxWidth: maxWidth ?? (compact ? '210px' : '260px'),
      }}
    >
      <CharacterPortrait
        characterId={state.passengerStatus?.characterId}
        archetype={state.passengerStatus?.archetype}
        mood={state.passengerStatus?.mood}
        size={compact ? 32 : 38}
        hideLabels={true}
        icon={
          state.passengerStatus?.status === 'OnTrip' ? (
            <IconUser size={compact ? 16 : 19} color="var(--text-primary, #F8FAFC)" />
          ) : (
            <IconMotorcycle size={compact ? 16 : 19} color="var(--info-sky, #38BDF8)" />
          )
        }
      />
      <div style={{ minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <span
            style={{
              fontSize: compact ? '13px' : '14px',
              fontWeight: 800,
              color: 'var(--text-primary, #F8FAFC)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {displayName}
          </span>
          {(() => {
            const pillColor = hasActivePassenger ? moodInfo.color : '#38bdf8';
            return (
              <span
                data-testid="hud-passenger-mood"
                style={{
                  fontSize: '10px',
                  fontWeight: 800,
                  color: pillColor,
                  background: 'rgba(15, 23, 42, 0.7)',
                  border: `1px solid ${pillColor}`,
                  borderRadius: '9999px',
                  padding: '1px 6px',
                  whiteSpace: 'nowrap',
                }}
              >
                {hasActivePassenger
                  ? state.passengerStatus?.mood !== undefined
                    ? `${t(moodInfo.key)} ${localDigits(Math.round(state.passengerStatus.mood * 100))}%`
                    : t(moodInfo.key)
                  : t('hud.status.available')}
              </span>
            );
          })()}
        </div>
        <div style={{ fontSize: compact ? '11px' : '13px', color: 'var(--text-muted, #94A3B8)', fontWeight: 600 }}>
          {t(passengerHintKey(state.passengerStatus?.status))}
          {state.etaMinutes !== undefined && ` • ${t('hud.eta', { min: localDigits(state.etaMinutes) })}`}
        </div>
      </div>
    </div>
  );
}

function RideWaitBanner({ compact = false }: { compact?: boolean }): JSX.Element | null {
  const wait = rideWaitSignal.value;
  if (!wait) return null;
  const ratio =
    wait.totalSimSec > 0
      ? Math.max(0, Math.min(1, 1 - wait.remainingSimSec / wait.totalSimSec))
      : 1;
  const remMin = Math.max(1, Math.ceil(wait.remainingGameMin));
  const titleText = wait.placeKey
    ? `${t(wait.labelKey)} • ${t(wait.placeKey)}`
    : t(wait.labelKey);

  return (
    <div
      data-testid="hud-wait-banner"
      style={{
        pointerEvents: 'auto',
        background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
        border: '1px solid rgba(56, 189, 248, 0.45)',
        backdropFilter: 'blur(10px)',
        borderRadius: '12px',
        padding: compact ? '6px 10px' : '8px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: '5px',
        minWidth: compact ? '200px' : '250px',
        maxWidth: '340px',
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.45)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
          fontSize: compact ? '11px' : '12px',
          fontWeight: 700,
          color: '#e2e8f0',
        }}
      >
        <span>{titleText}</span>
        <span style={{ color: 'var(--info-sky, #38BDF8)', whiteSpace: 'nowrap' }}>
          {t('hud.wait.remaining', { min: localDigits(remMin) })}
        </span>
      </div>
      <div
        style={{
          height: '5px',
          width: '100%',
          background: 'rgba(255, 255, 255, 0.14)',
          borderRadius: '4px',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${Math.round(ratio * 100)}%`,
            background: 'linear-gradient(90deg, #38bdf8, #22c55e)',
            transition: 'width 0.15s linear',
          }}
        />
      </div>
      {wait.canCancel && (
        <button
          type="button"
          data-testid="hud-wait-cancel"
          onClick={() => cancelRideWait()}
          style={{
            alignSelf: 'flex-end',
            padding: compact ? '3px 8px' : '4px 10px',
            background: 'rgba(239, 68, 68, 0.16)',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            borderRadius: '7px',
            color: '#fca5a5',
            fontSize: '11px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {t('hud.wait.cancel')}
        </button>
      )}
    </div>
  );
}

export function HudView({
  state,
  minimapHostRef,
}: {
  state: HudState;
  minimapHostRef?: Ref<HTMLDivElement>;
}): JSX.Element {
  const fuelPct = Math.max(0, Math.min(100, Math.round((state.fuelL / (state.fuelMaxL || 8)) * 100)));
  const isLowFuel = fuelPct <= 20;
  const conditionPct = state.conditionPct ?? 100;
  const netView = netEarningsView(state.todayNetEarnings);
  const gearLabel = `G${localDigits(state.gear ?? 1)}`;
  const isTouch = isTouchDevice();

  // 1. Complete First-Person Helmet/Handlebar View
  if (state.isFirstPerson) {
    return (
      <div
        id="hud"
        data-testid="hud-first-person"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          alignItems: 'stretch',
          padding: 'calc(12px + env(safe-area-inset-top, 0px)) calc(12px + env(safe-area-inset-right, 0px)) calc(12px + env(safe-area-inset-bottom, 0px)) calc(12px + env(safe-area-inset-left, 0px))',
          boxSizing: 'border-box',
          fontFamily: "var(--font-sans, 'Hind Siliguri', 'Segoe UI', system-ui, sans-serif)",
          color: 'var(--text-primary, #F8FAFC)',
          userSelect: 'none',
        }}
      >
        {/* Top Helmet Visor Strip: Minimap + District, Objective Pill, Rating & Clock (+ Earnings on touch) */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', width: '100%' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <div
              id="minimap-container"
              data-testid="hud-minimap-host"
              ref={minimapHostRef}
              style={{
                width: isTouch ? 'clamp(80px, 18dvh, 116px)' : 'clamp(88px, 18dvh, 128px)',
                height: isTouch ? 'clamp(80px, 18dvh, 116px)' : 'clamp(88px, 18dvh, 128px)',
                position: 'relative',
                borderRadius: '50%',
                overflow: 'hidden',
                border: '2px solid rgba(56, 189, 248, 0.4)',
                boxShadow: '0 4px 16px rgba(0, 0, 0, 0.6)',
              }}
            />
            <DistrictBadge districtName={state.districtName} districtId={state.districtId} />
          </div>
          <ObjectivePill state={state} compact={true} topOffsetPx={isTouch ? 56 : 0} />
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px' }}>
            {isTouch && (
              <div
                data-testid="hud-earnings"
                style={{
                  background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
                  border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))',
                  backdropFilter: 'blur(8px)',
                  borderRadius: '12px',
                  padding: '4px 10px',
                  textAlign: 'right',
                  boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
                }}
              >
                <div style={{ fontSize: '10px', textTransform: 'uppercase', color: 'var(--text-muted, #94A3B8)', fontWeight: 700 }}>
                  {t('hud.earnings', { amount: '' }).replace(/: ৳/, '')}
                </div>
                <div style={{ fontSize: '15px', fontWeight: 900, color: netView.negative ? 'var(--danger-red, #EF4444)' : 'var(--uthao-green, #22C55E)', lineHeight: 1.2 }}>
                  {netView.text}
                </div>
              </div>
            )}
            <div
              style={{
                background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
                border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))',
                borderRadius: '12px',
                padding: isTouch ? '4px 8px' : '5px 10px',
                display: 'flex',
                alignItems: 'center',
                gap: isTouch ? '6px' : '8px',
                fontSize: isTouch ? '11px' : '12px',
                fontWeight: 700,
                backdropFilter: 'blur(8px)',
                whiteSpace: 'nowrap',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--dhaka-amber, #F59E0B)' }}>
                <IconStar size={isTouch ? 12 : 13} color="var(--dhaka-amber, #F59E0B)" />
                {localDigits(state.rating ? state.rating.toFixed(1) : '5.0')}
              </span>
              <span style={{ color: '#475569' }}>|</span>
              <span data-testid="hud-datetime" style={{ color: 'var(--text-secondary, #CBD5E1)' }}>
                {localDigits(state.shiftClock)} • {t('hud.day', { day: localDigits(state.shiftDay || 1) })}
              </span>
            </div>
          </div>
        </div>

        {/* Floating Ride Wait Banner: positioned independently so it never pushes bottom pods out of viewport */}
        <div
          style={{
            position: 'absolute',
            top: isTouch ? '116px' : '74px',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 2,
            pointerEvents: 'none',
          }}
        >
          <RideWaitBanner compact={true} />
        </div>

        {/* Bottom Cluster: Subtitle, Quick Actions, Handlebar Pod + Passenger Chip */}
        <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
          {state.dialogueSubtitle && (
            <div
              style={{
                position: 'absolute',
                bottom: '100%',
                left: '50%',
                transform: 'translateX(-50%)',
                marginBottom: '6px',
                width: 'max-content',
                maxWidth: 'min(92vw, 420px)',
                pointerEvents: 'none',
                zIndex: 2,
              }}
            >
              <DialogueSubtitleBubble subtitle={state.dialogueSubtitle} />
            </div>
          )}

          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
              width: '100%',
              gap: isTouch ? '6px' : '10px',
              paddingLeft: isTouch ? '27%' : undefined,
              paddingRight: isTouch ? '27%' : undefined,
              boxSizing: 'border-box',
            }}
          >
            {isTouch ? (
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px', minWidth: 0, maxWidth: '142px' }}>
                <QuickActions state={state} compact={true} />
                <PassengerChip state={state} compact={true} maxWidth="142px" />
              </div>
            ) : (
              <PassengerChip state={state} compact={true} />
            )}

            {/* Compact Instrument Pod on Handlebars */}
            <div
              data-testid="hud-speed-pod"
              style={{
                background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
                border: '2px solid var(--info-sky-border, rgba(56, 189, 248, 0.42))',
                borderRadius: isTouch ? '14px' : '18px',
                padding: isTouch ? '6px 8px' : '10px 18px',
                display: 'flex',
                alignItems: 'center',
                flexWrap: isTouch ? 'wrap' : 'nowrap',
                gap: isTouch ? '6px' : '16px',
                maxWidth: isTouch ? '156px' : undefined,
                boxShadow: '0 8px 32px rgba(0, 0, 0, 0.7)',
                backdropFilter: 'blur(8px)',
              }}
            >
              {/* Gear + Speed */}
              <div style={{ display: 'flex', alignItems: 'center', gap: isTouch ? '6px' : '10px' }}>
                <span
                  data-testid="hud-gear"
                  style={{
                    fontSize: isTouch ? '12px' : '14px',
                    fontWeight: 800,
                    color: 'var(--info-sky, #38BDF8)',
                    background: 'var(--info-sky-dim, rgba(56, 189, 248, 0.2))',
                    padding: isTouch ? '2px 6px' : '3px 8px',
                    borderRadius: '6px',
                  }}
                >
                  {gearLabel}
                </span>
                <div style={{ textAlign: 'center' }}>
                  <div
                    id="hud-speed"
                    style={{
                      fontSize: isTouch ? '22px' : '28px',
                      fontWeight: 900,
                      lineHeight: 1,
                      color: '#ffffff',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {localDigits(Math.round(state.speedKmh))}
                  </div>
                  <div style={{ fontSize: isTouch ? '10px' : '11px', color: 'var(--text-muted, #94A3B8)', letterSpacing: '1px', fontWeight: 700 }}>
                    {t('hud.speed_unit')}
                  </div>
                </div>
              </div>

              <div style={{ width: '1px', height: isTouch ? '28px' : '36px', background: 'rgba(255, 255, 255, 0.15)' }} />

              {/* Fuel & Bike Condition */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: isTouch ? '4px' : '6px', minWidth: isTouch ? '68px' : '100px' }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 700, color: isLowFuel ? 'var(--danger-red, #EF4444)' : 'var(--text-muted, #94A3B8)' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                      <IconFuel size={12} /> {t('hud.fuel')}
                    </span>
                    <span>{localDigits(fuelPct)}%</span>
                  </div>
                  <div style={{ height: '5px', width: '100%', background: 'rgba(255, 255, 255, 0.15)', borderRadius: '4px', marginTop: '3px', overflow: 'hidden' }}>
                    <div
                      data-testid="hud-fuel-bar"
                      style={{
                        height: '100%',
                        width: `${fuelPct}%`,
                        background: isLowFuel ? 'var(--danger-red, #EF4444)' : 'linear-gradient(90deg, var(--uthao-green, #22C55E), var(--info-sky, #38BDF8))',
                        transition: 'width 0.3s ease',
                      }}
                    />
                  </div>
                </div>
                <ConditionMeter conditionPct={conditionPct} compact={true} />
              </div>

              {/* Turn Guidance */}
              {state.nextTurn && (
                <>
                  {!isTouch && <div style={{ width: '1px', height: '36px', background: 'rgba(255, 255, 255, 0.15)' }} />}
                  <div
                    data-testid="hud-next-turn"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      fontSize: isTouch ? '11px' : '13px',
                      fontWeight: 700,
                      color: 'var(--info-sky, #38BDF8)',
                      width: isTouch ? '100%' : undefined,
                      borderTop: isTouch ? '1px solid rgba(255, 255, 255, 0.12)' : undefined,
                      paddingTop: isTouch ? '4px' : undefined,
                    }}
                  >
                    <TurnDirectionIcon direction={state.nextTurn.direction} size={isTouch ? 15 : 18} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{state.nextTurn.text}</span>
                  </div>
                </>
              )}

              {/* Earnings (desktop handlebar pod only; touch renders in top-right) */}
              {!isTouch && (
                <div data-testid="hud-earnings" style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '15px', fontWeight: 800, color: netView.negative ? 'var(--danger-red, #EF4444)' : 'var(--uthao-green, #22C55E)' }}>
                    {netView.text}
                  </div>
                  <div style={{ fontSize: '11px', color: 'var(--text-muted, #94A3B8)' }}>
                    {localDigits(state.shiftClock)}
                  </div>
                </div>
              )}
            </div>

            {!isTouch && <QuickActions state={state} compact={true} />}
          </div>
        </div>
      </div>
    );
  }

  // 2. Full Standard Third-Person Riding HUD
  return (
    <div
      id="hud"
      data-testid="hud"
      style={{
        position: 'absolute',
        inset: 0,
        pointerEvents: 'none',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 'calc(12px + env(safe-area-inset-top, 0px)) calc(12px + env(safe-area-inset-right, 0px)) calc(12px + env(safe-area-inset-bottom, 0px)) calc(12px + env(safe-area-inset-left, 0px))',
        boxSizing: 'border-box',
        fontFamily: "var(--font-sans, 'Hind Siliguri', 'Segoe UI', system-ui, sans-serif)",
        color: 'var(--text-primary, #F8FAFC)',
        userSelect: 'none',
      }}
    >
      {/* Top Header Bar: Minimap + District (Left), Objective Pill (Center), Earnings + Rating + Clock (Right) */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', width: '100%' }}>
        {/* Top-Left: Minimap Container Anchor, District Badge & Next Turn */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div
            id="minimap-container"
            data-testid="hud-minimap-host"
            ref={minimapHostRef}
            style={{
              width: isTouch ? 'clamp(92px, 22dvh, 152px)' : 'clamp(108px, 24dvh, 152px)',
              height: isTouch ? 'clamp(92px, 22dvh, 152px)' : 'clamp(108px, 24dvh, 152px)',
              position: 'relative',
              borderRadius: '50%',
              overflow: 'hidden',
              border: '2px solid rgba(56, 189, 248, 0.4)',
              boxShadow: '0 4px 16px rgba(0, 0, 0, 0.6)',
            }}
          />

          <DistrictBadge districtName={state.districtName} districtId={state.districtId} />

          {/* Next Turn Instruction Pill */}
          {state.nextTurn && (
            <div
              data-testid="hud-next-turn"
              style={{
                alignSelf: 'flex-start',
                background: 'var(--surface-panel, rgba(15, 23, 42, 0.9))',
                border: '1px solid var(--info-sky-border, rgba(56, 189, 248, 0.42))',
                backdropFilter: 'blur(8px)',
                borderRadius: '12px',
                padding: '6px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                fontSize: '13px',
                fontWeight: 700,
                color: 'var(--info-sky, #38BDF8)',
                boxShadow: 'var(--hud-badge-shadow, 0 4px 12px rgba(0, 0, 0, 0.4))',
              }}
            >
              <TurnDirectionIcon direction={state.nextTurn.direction} size={18} />
              <span>{state.nextTurn.text}</span>
            </div>
          )}
        </div>

        {/* Top-Center: Compact Objective, Fare Pill & Active Wait Banner */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '6px' }}>
          <ObjectivePill state={state} compact={isTouch} topOffsetPx={isTouch ? 56 : 0} />
          <RideWaitBanner compact={isTouch} />
        </div>

        {/* Top-Right: Fullscreen button, Earnings, Rating & Shift Clock */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: isTouch ? '4px' : '6px' }}>
          <button
            type="button"
            data-testid="hud-btn-fullscreen"
            onClick={() => void handleToggleFullscreenAndLock()}
            style={{
              pointerEvents: 'auto',
              background: 'var(--surface-panel, rgba(15, 23, 42, 0.9))',
              border: '1px solid var(--border-strong, rgba(255, 255, 255, 0.2))',
              borderRadius: '12px',
              color: 'var(--text-primary, #F8FAFC)',
              padding: isTouch ? '4px 8px' : '6px 12px',
              fontSize: isTouch ? '11px' : '13px',
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              backdropFilter: 'blur(8px)',
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
              minHeight: isTouch ? '44px' : '36px',
              minWidth: isTouch ? '44px' : undefined,
            }}
            title={t('hud.fullscreen')}
          >
            <IconFullscreen size={isTouch ? 12 : 14} /> {t('hud.fullscreen')}
          </button>

          {/* Earnings Badge */}
          <div
            data-testid="hud-earnings"
            style={{
              background: 'var(--surface-panel, rgba(15, 23, 42, 0.9))',
              border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))',
              backdropFilter: 'blur(8px)',
              borderRadius: '12px',
              padding: isTouch ? '4px 10px' : '6px 14px',
              textAlign: 'right',
              boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
            }}
          >
            <div style={{ fontSize: isTouch ? '10px' : '12px', textTransform: 'uppercase', color: 'var(--text-muted, #94A3B8)', fontWeight: 700 }}>
              {t('hud.earnings', { amount: '' }).replace(/: ৳/, '')}
            </div>
            <div style={{ fontSize: isTouch ? '15px' : '18px', fontWeight: 900, color: netView.negative ? 'var(--danger-red, #EF4444)' : 'var(--uthao-green, #22C55E)', lineHeight: 1.2 }}>
              {netView.text}
            </div>
          </div>

          {/* Rating & Shift Clock Badge */}
          <div
            style={{
              background: 'var(--surface-panel, rgba(15, 23, 42, 0.9))',
              border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))',
              backdropFilter: 'blur(8px)',
              borderRadius: '12px',
              padding: isTouch ? '4px 8px' : '6px 12px',
              display: 'flex',
              alignItems: 'center',
              gap: isTouch ? '6px' : '10px',
              fontSize: isTouch ? '11px' : '13px',
              fontWeight: 700,
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: 'var(--dhaka-amber, #F59E0B)' }}>
              <IconStar size={isTouch ? 12 : 14} color="var(--dhaka-amber, #F59E0B)" />
              {localDigits(state.rating ? state.rating.toFixed(1) : '5.0')}
            </span>
            <span style={{ color: '#475569' }}>|</span>
            <span data-testid="hud-datetime" style={{ color: 'var(--text-secondary, #CBD5E1)' }}>
              {localDigits(state.shiftClock || '07:30')} • {t('hud.day', { day: localDigits(state.shiftDay || 1) })}
            </span>
          </div>
        </div>
      </div>

      {/* Passenger Dialogue Subtitle Bubble */}
      {state.dialogueSubtitle && <DialogueSubtitleBubble subtitle={state.dialogueSubtitle} />}

      {/* Bottom Bar: Passenger Chip (Left), Quick Actions (Center), Speedometer / Gear / Condition / Fuel Cluster (Right) */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-end',
          gap: isTouch ? '8px' : '12px',
          width: '100%',
          paddingLeft: isTouch ? '27%' : undefined,
          paddingRight: isTouch ? '27%' : undefined,
          boxSizing: 'border-box',
        }}
      >
        {isTouch ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '6px', minWidth: 0 }}>
            <QuickActions state={state} compact={true} />
            <PassengerChip state={state} compact={true} />
          </div>
        ) : (
          <>
            <PassengerChip state={state} />
            <QuickActions state={state} />
          </>
        )}

        {/* Bottom-Right: Speedometer, Gear, Condition & Fuel Gauge Pod */}
        <div
          data-testid="hud-speed-pod"
          style={{
            background: 'var(--surface-panel, rgba(15, 23, 42, 0.92))',
            border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.12))',
            borderRadius: '16px',
            padding: isTouch ? '8px 10px' : '12px 18px',
            color: 'var(--text-primary, #F8FAFC)',
            boxShadow: '0 8px 30px rgba(0, 0, 0, 0.6)',
            textAlign: 'right',
            minWidth: isTouch ? '124px' : '165px',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            flexDirection: 'column',
            gap: isTouch ? '4px' : '6px',
          }}
        >
          {/* Speed & Gear */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: isTouch ? '8px' : '14px' }}>
            <span
              data-testid="hud-gear"
              style={{
                fontSize: isTouch ? '12px' : '14px',
                fontWeight: 800,
                color: 'var(--info-sky, #38BDF8)',
                background: 'var(--info-sky-dim, rgba(56, 189, 248, 0.18))',
                padding: isTouch ? '2px 7px' : '3px 9px',
                borderRadius: '6px',
              }}
            >
              {gearLabel}
            </span>
            <div>
              <div
                id="hud-speed"
                style={{
                  fontSize: isTouch ? '24px' : '36px',
                  fontWeight: 900,
                  lineHeight: 1,
                  color: '#ffffff',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {localDigits(Math.round(state.speedKmh))}
              </div>
              <div
                style={{
                  fontSize: isTouch ? '10px' : '12px',
                  letterSpacing: '1px',
                  color: 'var(--text-muted, #94A3B8)',
                  fontWeight: 700,
                  marginTop: '2px',
                }}
              >
                {t('hud.speed_unit')}
              </div>
            </div>
          </div>

          {/* Bike Condition Bar */}
          <ConditionMeter conditionPct={conditionPct} compact={isTouch} />

          {/* Fuel Level Bar */}
          <div style={{ width: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', fontSize: isTouch ? '11px' : '12px', color: isLowFuel ? 'var(--danger-red, #EF4444)' : 'var(--text-muted, #94A3B8)', fontWeight: 700 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {isLowFuel ? <IconWarning size={13} color="var(--danger-red, #EF4444)" /> : <IconFuel size={13} />}
                {isLowFuel ? t('hud.fuel_low') : t('hud.fuel')}
              </span>
              <span>{localDigits(fuelPct)}% ({localDigits(state.fuelL.toFixed(1))}L)</span>
            </div>
            <div
              style={{
                height: '6px',
                width: '100%',
                background: 'rgba(255, 255, 255, 0.15)',
                borderRadius: '4px',
                overflow: 'hidden',
                marginTop: '3px',
              }}
            >
              <div
                data-testid="hud-fuel-bar"
                style={{
                  height: '100%',
                  width: `${fuelPct}%`,
                  background: isLowFuel
                    ? 'var(--danger-red, #EF4444)'
                    : 'linear-gradient(90deg, var(--uthao-green, #22C55E) 0%, var(--info-sky, #38BDF8) 100%)',
                  transition: 'width 0.25s ease',
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Reactive HUD panel mounted inside the single `<App />` Preact root. */
export function Hud({ minimapCanvas }: { minimapCanvas?: HTMLCanvasElement | null } = {}): JSX.Element {
  const state = hudSignal.value;
  const minimapHostRef = useRef<HTMLDivElement | null>(null);
  const canvasToMount = minimapCanvas ?? minimapCanvasSignal.value;

  useEffect(() => {
    const host = minimapHostRef.current;
    if (!host || !canvasToMount) return;
    if (canvasToMount.parentNode !== host) {
      host.appendChild(canvasToMount);
    }
    return () => {
      if (canvasToMount.parentNode === host) {
        host.removeChild(canvasToMount);
      }
    };
  }, [canvasToMount, state.isFirstPerson]);

  return <HudView state={state} minimapHostRef={minimapHostRef} />;
}
