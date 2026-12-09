/*
 * CuraNexa design tokens (req 21 UI/UX). One source for colour, type, spacing and status semantics,
 * fed into Ant Design's ConfigProvider so every component shares them.
 * Status colours are never the only signal: every status tag also carries text.
 */
import type { ThemeConfig } from 'antd';

export const brand = {
  primary: '#0b5cad',
  navy: '#14263a',
  success: '#1e6b30',
  warning: '#8a5300',
  error: '#a4161a',
  info: '#0b5cad',
  surface: '#f5f7fa',
  border: '#d3d8de',
  muted: '#59636e',
  focus: '#ffbf47',
};

export const theme: ThemeConfig = {
  token: {
    colorPrimary: brand.primary,
    colorSuccess: brand.success,
    colorWarning: '#b45309',
    colorError: brand.error,
    colorInfo: brand.info,
    colorBgLayout: brand.surface,
    colorBorder: brand.border,
    colorTextSecondary: brand.muted,
    borderRadius: 6,
    fontSize: 14,
    fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
    controlHeight: 34,
  },
  components: {
    Layout: { headerBg: brand.navy, siderBg: '#ffffff', headerHeight: 56, headerPadding: '0 16px' },
    Menu: { itemSelectedBg: '#e8f0fa', itemSelectedColor: brand.primary, groupTitleFontSize: 11 },
    Table: { headerBg: '#f0f3f6', cellPaddingBlockSM: 6 },
    Card: { headerFontSize: 15 },
  },
};

/** Semantic status → antd Tag colour. Text label always shown alongside. */
export const STATUS_COLOUR: Record<string, string> = {
  booked: 'blue', arrived: 'cyan', waiting: 'gold', in_consultation: 'purple', completed: 'green', dna: 'red', cancelled: 'default',
  free: 'green', full: 'default', blocked: 'red', offered: 'gold', expired: 'default', removed: 'default',
  Emergency: 'red', Urgent: 'orange', 'Priority Review': 'orange', Routine: 'blue', 'Non-Triage': 'default',
  urgent: 'red', soon: 'orange', routine: 'blue',
};
