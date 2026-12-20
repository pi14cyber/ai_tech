window.__ModuleLoader__.load({
  id: '@local/dsh-quota',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-quota'

    const DICT_RU = {
      title: 'Квоты',
      loading: 'загружаю…',
      updated: 'обновлено',
      refresh: 'Обновить',
      unavailable: 'нет данных',
      error: 'не удалось получить',
      remaining: 'осталось',
      used: 'использовано',
      reset: 'сброс',
      available: 'доступно',
      no: 'нет',
      yes: 'да',
      other: 'Другие провайдеры',
      rolling: '5ч',
      weekly: 'нед',
      monthly: 'мес',
      deepseek: 'DeepSeek API',
      opencode: 'OpenCode Go',
      total: 'всего',
      granted: 'грант',
      toppedUp: 'пополнено',
    }
    const DICT_EN = {
      title: 'Quotas',
      loading: 'loading…',
      updated: 'updated',
      refresh: 'Refresh',
      unavailable: 'no data',
      error: 'request failed',
      remaining: 'left',
      used: 'used',
      reset: 'resets',
      available: 'available',
      no: 'no',
      yes: 'yes',
      other: 'Other providers',
      rolling: '5h',
      weekly: 'week',
      monthly: 'month',
      deepseek: 'DeepSeek API',
      opencode: 'OpenCode Go',
      total: 'total',
      granted: 'granted',
      toppedUp: 'topped up',
    }

    function percent(n) {
      return Number.isFinite(n) ? `${Math.round(n)}%` : '—'
    }

    function resetText(iso) {
      if (!iso) return '—'
      const date = new Date(iso)
      return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString()
    }

    const styles = {
      dock: {
        display: 'flex', flexDirection: 'column', gap: '4px', margin: '0 8px 6px',
        padding: '5px 9px', border: '1px solid color-mix(in srgb, currentColor 15%, transparent)',
        borderRadius: '8px', fontSize: '12px', lineHeight: '1.45', color: 'inherit', opacity: '0.9',
      },
      summary: { cursor: 'pointer', userSelect: 'text', listStylePosition: 'inside' },
      row: { display: 'flex', flexWrap: 'wrap', gap: '5px 12px', alignItems: 'baseline' },
      muted: { opacity: '0.65' },
      button: {
        border: '1px solid color-mix(in srgb, currentColor 25%, transparent)',
        background: 'transparent', color: 'inherit', borderRadius: '6px', padding: '2px 8px',
        font: 'inherit', cursor: 'pointer',
      },
    }

    function QuotaDock({ t }) {
      const [state, setState] = React.useState({ loading: true, snapshot: null, error: '' })
      const load = React.useCallback(async (force) => {
        setState((current) => ({ ...current, loading: true, error: '' }))
        try {
          const response = await fetch(force ? '/dsh-quota/state?fresh=1' : '/dsh-quota/state', {
            method: 'GET', cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' },
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          const snapshot = await response.json()
          setState({ loading: false, snapshot, error: '' })
        } catch (error) {
          setState((current) => ({ ...current, loading: false, error: String(error && error.message || t('error')) }))
        }
      }, [t])

      React.useEffect(() => {
        void load(false)
        const timer = setInterval(() => { void load(false) }, 60000)
        return () => clearInterval(timer)
      }, [load])

      const snapshot = state.snapshot
      const opencode = snapshot && snapshot.opencode
      const deepseek = snapshot && snapshot.deepseek
      const pieces = []
      if (!snapshot) {
        pieces.push(state.error ? `${t('title')}: ${t('error')}` : `${t('title')}: ${t('loading')}`)
      } else {
        if (opencode && opencode.ok) {
          const vals = opencode.windows.map((w) => `${t(w.key)} ${percent(w.remainingPercent)}`)
          pieces.push(`${t('opencode')}: ${vals.join(' · ')}`)
        } else {
          pieces.push(`${t('opencode')}: ${t('unavailable')}`)
        }
        if (deepseek && deepseek.ok) {
          if (deepseek.available === false) pieces.push(`${t('deepseek')}: ${t('no')}`)
          else if (deepseek.wallets.length) pieces.push(`${t('deepseek')}: ${deepseek.wallets.map((w) => `${w.currency} ${w.total}`).join(' · ')}`)
          else pieces.push(`${t('deepseek')}: ${t('unavailable')}`)
        } else {
          pieces.push(`${t('deepseek')}: ${t('unavailable')}`)
        }
        pieces.push(`${t('updated')} ${new Date(snapshot.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
      }

      return h('details', { style: styles.dock },
        h('summary', { style: styles.summary }, pieces.join('  ·  ')),
        snapshot ? h('div', { style: styles.row, 'aria-live': 'polite' },
          h('strong', null, t('opencode')),
          opencode && opencode.ok
            ? opencode.windows.map((w) => h('span', { key: w.key },
              `${t(w.key)} ${percent(w.remainingPercent)} (${t('used')} ${percent(w.usedPercent)}; ${t('reset')} ${resetText(w.resetsAt)})`))
            : h('span', null, `${t('unavailable')}${opencode && opencode.reason ? ` — ${opencode.reason}` : ''}`),
          h('strong', { style: { marginLeft: '8px' } }, t('deepseek')),
          deepseek && deepseek.ok
            ? (deepseek.wallets.length
              ? deepseek.wallets.map((w, index) => h('span', { key: `${w.currency}-${index}` },
                `${w.currency}: ${t('total')} ${w.total}; ${t('granted')} ${w.granted}; ${t('toppedUp')} ${w.toppedUp}; ${t('available')} ${deepseek.available === false ? t('no') : deepseek.available === true ? t('yes') : '—'}`))
              : h('span', null, `${t('available')}: ${deepseek.available === false ? t('no') : deepseek.available === true ? t('yes') : '—'}`))
            : h('span', null, `${t('unavailable')}${deepseek && deepseek.reason ? ` — ${deepseek.reason}` : ''}`),
        snapshot && Array.isArray(snapshot.otherProviders) && snapshot.otherProviders.length
          ? h('div', { style: styles.muted }, `${t('other')}: ${snapshot.otherProviders.join(', ')}`) : null,
        state.error ? h('div', { role: 'status' }, `${t('error')}: ${state.error}`) : null,
        h('div', null, h('button', { type: 'button', style: styles.button, disabled: state.loading,
          onClick: () => { void load(true) } }, state.loading ? t('loading') : t('refresh')))) : null)
    }

    return {
      name: '@local/dsh-quota',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { ru: DICT_RU, en: DICT_EN }), 'dsh-quota: dictionaries')
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: '@local/dsh-quota/dock',
          order: 45,
          locale: NS,
        }, QuotaDock))
      },
    }
  },
})
