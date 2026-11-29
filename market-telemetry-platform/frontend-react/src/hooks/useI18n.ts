import { useState } from 'react';

export type Lang = 'en' | 'zh';

const dict = {
  en: {
    brand: 'Momology Markets',
    subtitle: 'Live Intraday Telemetry',
    watchlist: 'Watchlist',
    searchPlaceholder: 'Filter symbol...',
    all: 'All',
    crypto: 'Crypto',
    us: 'US Stocks/ETFs',
    commodities: 'Metals/FX',
    signIn: 'Sign In',
    signOut: 'Sign Out',
    security2fa: 'Security & 2FA',
    adminPanel: 'Permissions & Audit',
    guestBadge: 'Guest · Crypto Live',
    liveUsLockedTitle: 'Sign in required for live US equities & ETFs',
    liveUsLockedDesc:
      'Non-professional US market feeds are restricted to authenticated users with the markets:live_stream permission. Crypto (BTCUSDT) streams live 24/7 for everyone.',
    mfaRequiredHint: 'TOTP 2FA verification is enforced for US live feeds.',
    awaitingFeedTitle: 'Feed not yet assigned or awaiting API keys',
    awaitingFeedDesc:
      'Configure ALPACA_API_KEY / ALPACA_API_SECRET for US IEX tickers, or OANDA_API_TOKEN / OANDA_ACCOUNT_ID for XAUUSD & NDQ.',
    addSymbol: 'Add Symbol',
    diagnostics: 'Stream Diagnostics',
    wsLink: 'WS Link',
    browserRtt: 'Browser RTT',
    feedLatency: 'Feed → Server',
    throughput: 'Throughput',
    reconnects: 'Reconnects',
    backfills: 'Backfills',
    bid: 'Bid',
    ask: 'Ask',
    spread: 'Spread',
    noBarsYet: 'No intraday bars available for this symbol yet.',
  },
  zh: {
    brand: 'Momology 行情终端',
    subtitle: '实时日内行情流',
    watchlist: '自选列表',
    searchPlaceholder: '搜索代码...',
    all: '全部',
    crypto: '加密货币',
    us: '美股 / ETF',
    commodities: '贵金属 / 外汇',
    signIn: '登录',
    signOut: '退出登录',
    security2fa: '安全与 2FA',
    adminPanel: '权限与审计',
    guestBadge: '访客 · 加密实时',
    liveUsLockedTitle: '美股与 ETF 实时行情需登录授权',
    liveUsLockedDesc:
      '美股非专业行情源仅限已登录且具备 markets:live_stream 权限的用户访问。加密货币 (BTCUSDT) 对访客全天候 24/7 实时开放。',
    mfaRequiredHint: '美股实时行情已启用 TOTP 双因素认证要求。',
    awaitingFeedTitle: '暂无活跃数据源或等待配置密钥',
    awaitingFeedDesc:
      '请在服务端配置 ALPACA_API_KEY / ALPACA_API_SECRET 以启用美股 IEX 实时流，或配置 OANDA_API_TOKEN / OANDA_ACCOUNT_ID 以启用 XAUUSD 现货黄金与 NDQ 指数流。',
    addSymbol: '添加标的',
    diagnostics: '数据流诊断',
    wsLink: 'WS 连接',
    browserRtt: '浏览器延迟',
    feedLatency: '交易所 → 服务',
    throughput: '吞吐速率',
    reconnects: '重连次数',
    backfills: '补录次数',
    bid: '买一',
    ask: '卖一',
    spread: '点差',
    noBarsYet: '该标的暂无日内 K 线数据。',
  },
} as const;

export function useI18n() {
  const [lang, setLang] = useState<Lang>(() => {
    const saved = localStorage.getItem('momology_markets_lang');
    return saved === 'zh' ? 'zh' : 'en';
  });

  const toggle = () => {
    setLang((prev) => {
      const next = prev === 'en' ? 'zh' : 'en';
      localStorage.setItem('momology_markets_lang', next);
      return next;
    });
  };

  return { lang, toggle, t: dict[lang] };
}
