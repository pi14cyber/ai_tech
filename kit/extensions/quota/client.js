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
      note: 'Данные читаются при открытии вкладки и раз в 60 секунд; ключи не показываются.',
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
      note: 'Read when the tab opens and every 60 seconds; keys are never shown.',
    }

    function percent(n) {
      return Number.isFinite(n) ? `${Math.round(n)}%` : '—'
    }

    function resetText(iso) {
      if (!iso) return '—'
      const date = new Date(iso)
      return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString()
    }

    function yesNo(value, t) {
      return value === true ? t('yes') : value === false ? t('no') : '—'
    }

    const styles = {
      page: {
        height: '100%', overflowY: 'auto', boxSizing: 'border-box',
        padding: '18px 24px 36px', color: 'inherit', fontSize: '13px', lineHeight: '1.5',
      },
      inner: { maxWidth: '980px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' },
      head: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' },
      heading: { margin: 0, fontSize: '20px', fontWeight: '600', lineHeight: '1.25' },
      subhead: { display: 'flex', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' },
      muted: { opacity: '0.65' },
      card: {
        border: '1px solid color-mix(in srgb, currentColor 15%, transparent)',
        borderRadius: '12px', padding: '14px 16px',
        background: 'color-mix(in srgb, currentColor 3%, transparent)',
        display: 'flex', flexDirection: 'column', gap: '8px',
      },
      cardHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' },
      sectionTitle: { margin: 0, fontSize: '15px', fontWeight: '600' },
      row: {
        display: 'flex', alignItems: 'baseline', gap: '6px 16px', flexWrap: 'wrap',
        paddingTop: '8px', borderTop: '1px solid color-mix(in srgb, currentColor 9%, transparent)',
      },
      metricName: { minWidth: '52px', fontWeight: '600' },
      metricValue: { fontSize: '24px', fontWeight: '650', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.01em' },
      small: { fontSize: '12px', opacity: '0.7' },
      button: {
        border: '1px solid color-mix(in srgb, currentColor 25%, transparent)',
        background: 'transparent', color: 'inherit', borderRadius: '6px', padding: '3px 10px',
        font: 'inherit', cursor: 'pointer',
      },
      walletRow: { display: 'flex', alignItems: 'baseline', gap: '6px 14px', flexWrap: 'wrap' },
      currency: { fontWeight: '650', minWidth: '44px' },
      error: { color: 'inherit', borderLeft: '3px solid currentColor', paddingLeft: '10px' },
    }

    function QuotaView({ t }) {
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
      const updatedAt = snapshot && snapshot.at
        ? new Date(snapshot.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : ''

      const windows = opencode && opencode.ok && Array.isArray(opencode.windows) ? opencode.windows : []
      const wallets = deepseek && deepseek.ok && Array.isArray(deepseek.wallets) ? deepseek.wallets : []

      return h('div', { style: styles.page, 'data-dsh-quota-view': 'true' },
        h('div', { style: styles.inner },
          h('div', { style: styles.head },
            h('h2', { style: styles.heading }, t('title')),
            h('div', { style: styles.subhead },
              updatedAt ? h('span', { style: styles.small }, `${t('updated')} ${updatedAt}`) : null,
              h('button', {
                type: 'button', style: styles.button, disabled: state.loading,
                onClick: () => { void load(true) },
              }, state.loading ? t('loading') : t('refresh')))),

          state.error ? h('div', { role: 'alert', style: styles.error }, `${t('error')}: ${state.error}`) : null,

          !snapshot
            ? h('div', { style: styles.muted }, state.loading ? t('loading') : t('unavailable'))
            : h(React.Fragment, null,
              h('section', { style: styles.card, 'aria-label': t('opencode') },
                h('div', { style: styles.cardHead },
                  h('h3', { style: styles.sectionTitle }, t('opencode')),
                  h('span', { style: styles.small }, opencode && opencode.ok ? '' : t('unavailable'))),
                windows.length
                  ? windows.map((w) => h('div', { key: w.key, style: styles.row },
                    h('span', { style: styles.metricName }, t(w.key)),
                    h('span', { style: styles.metricValue }, percent(w.remainingPercent)),
                    h('span', { style: styles.small }, `${t('remaining')} · ${t('used')} ${percent(w.usedPercent)} · ${t('reset')} ${resetText(w.resetsAt)}`)))
                  : h('div', { style: styles.muted },
                    `${t('unavailable')}${opencode && opencode.reason ? ` — ${opencode.reason}` : ''}`)),

              h('section', { style: styles.card, 'aria-label': t('deepseek') },
                h('div', { style: styles.cardHead },
                  h('h3', { style: styles.sectionTitle }, t('deepseek')),
                  h('span', { style: styles.small },
                    deepseek && deepseek.ok
                      ? `${t('available')}: ${yesNo(deepseek.available, t)}`
                      : t('unavailable'))),
                deepseek && deepseek.ok
                  ? (wallets.length
                    ? wallets.map((w, index) => h('div', { key: `${w.currency}-${index}`, style: styles.walletRow },
                      h('span', { style: styles.currency }, w.currency),
                      h('span', null, `${t('total')} ${w.total}`),
                      h('span', { style: styles.small }, `${t('granted')} ${w.granted}`),
                      h('span', { style: styles.small }, `${t('toppedUp')} ${w.toppedUp}`)))
                    : h('div', { style: styles.muted }, `${t('available')}: ${yesNo(deepseek.available, t)}`))
                  : h('div', { style: styles.muted },
                    `${t('unavailable')}${deepseek && deepseek.reason ? ` — ${deepseek.reason}` : ''}`)),

              snapshot && Array.isArray(snapshot.otherProviders) && snapshot.otherProviders.length
                ? h('div', { style: styles.small }, `${t('other')}: ${snapshot.otherProviders.join(', ')}`)
                : null),

          h('div', { style: styles.small }, t('note'))))
    }

    return {
      name: '@local/dsh-quota',
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { ru: DICT_RU, en: DICT_EN }), 'dsh-quota: dictionaries')
        const translate = ctx.locale.bind(NS)
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: '@local/dsh-quota/view',
          order: 20,
          label: () => translate('title'),
          locale: NS,
        }, QuotaView))
      },
    }
  },
})
