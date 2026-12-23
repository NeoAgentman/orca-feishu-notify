// First-run setup guide: an eight-step wizard shown instead of the tabs while the guide is active.
// Progress lives in the worker (plugin storage), so closing the panel resumes the same step.
import type {
  OnboardingStep,
  PluginStateSnapshot,
  SetupCheck,
  SkillDiff,
  SkillSnapshot,
  SkillTarget
} from '../shared/protocol'
import { P, el, formatTime, maskOpenId, openExternalUrl, requestRender, runAction, setState, tx, wsBadge } from './core'
import { renderOutboxSettingsCard, renderWatchControls } from './settings'
import { REQUIRED_SCOPES, consoleUrl, renderSetupCard } from './setup'
import { renderRoutesCard } from './routes'

const STEPS: readonly OnboardingStep[] = ['welcome', 'app', 'checks', 'settings', 'test', 'routes', 'skill', 'done']

let skillInfo: SkillSnapshot | null = null
let skillLoading = false
let skillFeedback: { tone: 'success' | 'error'; text: string } | null = null
let skillDiff: SkillDiff | null = null
let testTrouble = false

function go(step: OnboardingStep): void {
  P.feedback = null
  void runAction(async () => {
    setState(await orca.plugin.request('onboarding.go', { step }))
  })
}

function request(name: 'onboarding.runChecks' | 'onboarding.sendVerifyCard' | 'onboarding.sendTest' | 'onboarding.testReceived'): void {
  void runAction(async () => {
    setState(await orca.plugin.request(name))
  })
}

function button(label: string, cls: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const b = el('button', cls ? { class: cls } : {}, label)
  b.disabled = P.busy || disabled
  b.addEventListener('click', onClick)
  return b
}

function linkButton(label: string, url: string): HTMLButtonElement {
  const b = el('button', { class: 'link-btn' }, label)
  b.addEventListener('click', () => openExternalUrl(url))
  return b
}

function bullets(items: string[]): HTMLElement {
  return el('ul', { class: 'guide-list' }, ...items.map((i) => el('li', {}, i)))
}

function renderStepper(current: OnboardingStep): HTMLElement {
  const index = STEPS.indexOf(current)
  const bar = el('ol', { class: 'stepper', 'aria-label': tx('guide.title') })
  STEPS.forEach((step, i) => {
    const cls = i < index ? 'step done' : i === index ? 'step current' : 'step'
    bar.append(
      el(
        'li',
        { class: cls, ...(i === index ? { 'aria-current': 'step' } : {}) },
        el('span', { class: 'step-dot' }, i < index ? '✓' : String(i + 1)),
        el('span', { class: 'step-label' }, tx(`guide.step.${step}`))
      )
    )
  })
  return bar
}

function stepBadge(kind: 'done' | 'todo' | 'attention' | 'optional'): HTMLElement {
  const cls = {
    done: 'badge badge-success',
    todo: 'badge badge-neutral',
    attention: 'badge badge-warning',
    optional: 'badge badge-accent'
  }[kind]
  return el('span', { class: cls }, tx(`guide.badge.${kind}`))
}

function stepCard(title: string, badge: HTMLElement | null, ...body: (Node | null)[]): HTMLElement {
  return el(
    'section',
    { class: 'card guide-card' },
    el('div', { class: 'card-header' }, el('h2', { class: 'guide-title' }, title), badge),
    ...body
  )
}

// Step 1
function renderWelcome(): HTMLElement {
  return stepCard(
    tx('guide.welcome.title'),
    null,
    el('p', { class: 'lead' }, tx('guide.welcome.intro')),
    bullets([tx('guide.welcome.f1'), tx('guide.welcome.f2'), tx('guide.welcome.f3')]),
    el('div', { class: 'subhead' }, tx('guide.welcome.stepsTitle')),
    el(
      'ol',
      { class: 'guide-list' },
      ...(['s1', 's2', 's3', 's4', 's6', 's5'] as const).map((k) => el('li', {}, tx(`guide.welcome.${k}`)))
    )
  )
}

// Step 2
function renderApp(s: PluginStateSnapshot): HTMLElement {
  const status = s.configured
    ? el('div', { class: 'banner success' }, tx('guide.app.connected', { id: s.appIdMasked }))
    : el('div', { class: 'banner' }, tx('guide.app.notConnected'))
  const manual = el(
    'details',
    { class: 'guide-details' },
    el('summary', {}, tx('guide.app.manualTitle')),
    el(
      'ol',
      { class: 'guide-list' },
      el('li', {}, tx('guide.app.manual1')),
      el(
        'li',
        {},
        tx('guide.app.manual2'),
        el(
          'ul',
          { class: 'scope-list' },
          ...REQUIRED_SCOPES.map((scope) =>
            el('li', {}, el('code', {}, scope), ' — ', tx(`scope.${scope}`))
          )
        )
      ),
      el('li', {}, tx('guide.app.manual3')),
      el('li', {}, tx('guide.app.manual4'))
    ),
    el('div', { class: 'row' }, linkButton(tx('guide.app.openConsole'), consoleUrl(s, '')))
  )
  return stepCard(
    tx('guide.app.title'),
    stepBadge(s.configured ? 'done' : 'todo'),
    el('div', { class: 'muted' }, tx('guide.app.desc')),
    status,
    renderSetupCard(s, true),
    manual
  )
}

// Step 3
const CHECK_BADGE: Record<SetupCheck['state'], string> = {
  ok: 'badge badge-success',
  confirmed: 'badge badge-success',
  todo: 'badge badge-neutral',
  fail: 'badge badge-danger',
  off: 'badge badge-neutral'
}

function renderCheckRow(s: PluginStateSnapshot, check: SetupCheck): HTMLElement {
  const label = el(
    'div',
    { class: 'check-text' },
    el('div', { class: 'check-label' }, tx(`check.${check.id}.label`)),
    el('div', { class: 'muted' }, tx(`check.${check.id}.hint`)),
    check.detail && check.state === 'fail' ? el('div', { class: 'field-error' }, check.detail) : null,
    check.id === 'groups' && check.state === 'fail'
      ? el('div', { class: 'row' }, linkButton(tx('guide.checks.openAuth'), consoleUrl(s, 'auth')))
      : null
  )
  const right = el(
    'div',
    { class: 'check-side' },
    el('span', { class: CHECK_BADGE[check.state] }, tx(`check.state.${check.state}`))
  )
  if (!check.auto && check.state !== 'ok') {
    const cb = el('input', { type: 'checkbox', 'aria-label': tx('guide.checks.manualDone') })
    cb.checked = check.state === 'confirmed'
    cb.disabled = P.busy
    cb.addEventListener('change', () => {
      const value = cb.checked
      void runAction(async () => {
        setState(await orca.plugin.request('onboarding.confirm', { id: check.id, value }))
      })
    })
    right.append(el('label', { class: 'switch-label' }, cb, tx('guide.checks.manualDone')))
  }
  return el('li', { class: `check-row check-${check.state}` }, el('span', { class: 'check-icon' }, iconFor(check.state)), label, right)
}

function iconFor(state: SetupCheck['state']): string {
  return state === 'ok' || state === 'confirmed' ? '✓' : state === 'fail' ? '!' : state === 'off' ? '–' : '○'
}

function renderChecks(s: PluginStateSnapshot): HTMLElement {
  const checks = s.onboarding.checks
  const failing = checks.some((c) => c.state === 'fail')
  const allGood = checks.every((c) => c.state === 'ok' || c.state === 'confirmed' || c.state === 'off')
  const sent = Boolean(s.onboarding.record.verifySentAt)
  const lastEvent = s.ws.lastEventAt ? formatTime(s.ws.lastEventAt) : tx('check.never')
  return stepCard(
    tx('guide.checks.title'),
    stepBadge(allGood ? 'done' : failing ? 'attention' : 'todo'),
    el('div', { class: 'muted' }, tx('guide.checks.desc')),
    el(
      'div',
      { class: 'row' },
      button(tx('guide.checks.run'), 'primary', () => request('onboarding.runChecks'), !s.configured),
      button(
        sent ? tx('guide.checks.resendCard') : tx('guide.checks.sendCard'),
        '',
        () => request('onboarding.sendVerifyCard'),
        !s.configured
      )
    ),
    sent ? el('div', { class: 'banner' }, tx('guide.checks.cardHint')) : null,
    el('ul', { class: 'check-list' }, ...checks.map((c) => renderCheckRow(s, c))),
    el(
      'div',
      { class: 'row-between' },
      el('div', { class: 'row' }, wsBadge(s.ws), el('span', { class: 'muted' }, `${tx('check.lastEvent')}: ${lastEvent}`)),
      el(
        'div',
        { class: 'row' },
        linkButton(tx('guide.checks.openAuth'), consoleUrl(s, 'auth')),
        linkButton(tx('guide.checks.openEvents'), consoleUrl(s, 'event')),
        linkButton(tx('guide.checks.openVersions'), consoleUrl(s, 'version'))
      )
    ),
    allGood ? null : el('div', { class: 'muted' }, tx('guide.checks.continueHint'))
  )
}

// Step 4
function renderSettingsStep(s: PluginStateSnapshot): HTMLElement {
  const card = stepCard(
    tx('guide.settings.title'),
    null,
    el('div', { class: 'muted' }, tx('guide.settings.desc')),
    ...renderWatchControls(s, true)
  )
  return el('div', { class: 'guide-stack' }, card, renderOutboxSettingsCard(s))
}

// Step 5
function renderTest(s: PluginStateSnapshot): HTMLElement {
  const r = s.onboarding.record
  const received = Boolean(r.testReceivedAt)
  const body: (Node | null)[] = [
    el('div', { class: 'muted' }, tx('guide.test.desc')),
    el('div', { class: 'row' }, button(tx('guide.test.send'), received ? '' : 'primary', () => request('onboarding.sendTest'), !s.configured))
  ]
  if (received) {
    body.push(el('div', { class: 'banner success' }, tx('guide.test.confirmed')))
  } else if (r.testSentAt) {
    body.push(
      el(
        'div',
        { class: 'banner' },
        tx('guide.test.sentAt', { time: formatTime(r.testSentAt) }),
        el(
          'div',
          { class: 'row' },
          button(tx('guide.test.gotIt'), 'primary', () => {
            testTrouble = false
            request('onboarding.testReceived')
          }),
          button(tx('guide.test.notArrived'), '', () => {
            testTrouble = true
            requestRender()
          })
        )
      )
    )
  }
  if (testTrouble && !received) {
    body.push(
      el(
        'div',
        { class: 'banner warning' },
        el('div', { class: 'subhead' }, tx('guide.test.troubleTitle')),
        bullets([tx('guide.test.trouble1'), tx('guide.test.trouble2'), tx('guide.test.trouble3'), tx('guide.test.trouble4')])
      )
    )
  }
  body.push(el('div', { class: 'muted' }, tx('guide.test.moreTests')))
  return stepCard(tx('guide.test.title'), stepBadge(received ? 'done' : 'todo'), ...body)
}

// Step 6 (optional): routes to group chats
function renderRoutesStep(s: PluginStateSnapshot): HTMLElement {
  const card = stepCard(
    tx('guide.routes.title'),
    stepBadge(s.routes.length > 0 ? 'done' : 'optional'),
    el('div', { class: 'muted' }, tx('guide.routes.desc')),
    el(
      'ol',
      { class: 'guide-list' },
      ...(['s1', 's2', 's3', 's4'] as const).map((k) => el('li', {}, tx(`guide.routes.${k}`)))
    ),
    el('div', { class: 'muted' }, tx('guide.routes.optional'))
  )
  return el('div', { class: 'guide-stack' }, card, renderRoutesCard(s))
}

// Step 7
function loadSkillInfo(): void {
  if (skillLoading) return
  skillLoading = true
  void orca.plugin
    .request('skill.status')
    .then((info: SkillSnapshot) => {
      skillInfo = info
    })
    .catch((err: unknown) => {
      skillFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
    })
    .finally(() => {
      skillLoading = false
      requestRender()
    })
}

function toggleDiff(target: SkillTarget): void {
  if (skillDiff?.botId === target.botId) {
    skillDiff = null
    requestRender()
    return
  }
  skillFeedback = null
  void runAction(async () => {
    try {
      skillDiff = await orca.plugin.request('skill.diff', { botId: target.botId })
    } catch (err) {
      skillFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
    }
  })
}

function renderSkillDiff(diff: SkillDiff): HTMLElement {
  const blocks: HTMLElement[] = []
  for (const f of diff.files) {
    const lines: HTMLElement[] = []
    for (const hunk of f.hunks) {
      if (hunk.skipped > 0) lines.push(el('div', { class: 'diff-skip' }, tx('guide.skill.diffSkipped', { count: String(hunk.skipped) })))
      for (const line of hunk.lines) {
        const [cls, mark] = line.kind === 'added' ? ['diff-add', '+ '] : line.kind === 'removed' ? ['diff-del', '- '] : ['', '  ']
        lines.push(el('div', { class: `diff-line ${cls}` }, mark + line.text))
      }
    }
    blocks.push(
      el('div', { class: 'check-label' }, f.missing ? tx('guide.skill.diffMissing', { file: f.file }) : f.file),
      el('div', { class: 'code-block diff' }, ...lines)
    )
  }
  return el(
    'div',
    { class: 'guide-stack' },
    el('div', { class: 'muted' }, diff.files.length > 0 ? tx('guide.skill.diffLegend') : tx('guide.skill.diffNone')),
    ...blocks
  )
}

function installFor(target: SkillTarget, overwrite: boolean): void {
  skillFeedback = null
  skillDiff = null
  void runAction(async () => {
    try {
      skillInfo = await orca.plugin.request('skill.install', { botId: target.botId, ...(overwrite ? { overwrite: true } : {}) })
      skillFeedback = { tone: 'success', text: tx('guide.skill.installedOk', { bot: target.botName }) }
    } catch (err) {
      skillFeedback = { tone: 'error', text: err instanceof Error ? err.message : String(err) }
    }
  })
}

const SKILL_BADGE: Record<SkillTarget['status'], [string, Parameters<typeof tx>[0]]> = {
  current: ['badge badge-success', 'guide.skill.installed'],
  outdated: ['badge badge-warning', 'guide.skill.outdated'],
  modified: ['badge badge-warning', 'guide.skill.modified'],
  missing: ['badge badge-neutral', 'guide.skill.missing'],
  noHome: ['badge badge-danger', 'guide.skill.noHome']
}

function renderSkillTarget(t: SkillTarget, sourceFound: boolean): HTMLElement {
  const [cls, key] = SKILL_BADGE[t.status]
  const action =
    t.status === 'missing'
      ? button(tx('guide.skill.install'), 'primary', () => installFor(t, false), !sourceFound)
      : t.status === 'outdated'
        ? button(tx('guide.skill.update'), 'primary', () => installFor(t, false), !sourceFound)
        : t.status === 'modified'
          ? el(
              'div',
              { class: 'row' },
              button(
                tx(skillDiff?.botId === t.botId ? 'guide.skill.hideDiff' : 'guide.skill.viewDiff'),
                '',
                () => toggleDiff(t),
                !sourceFound
              ),
              button(tx('guide.skill.overwrite'), '', () => installFor(t, true), !sourceFound)
            )
          : null
  return el(
    'li',
    { class: 'skill-row' },
    el(
      'div',
      { class: 'check-text' },
      el('div', { class: 'check-label' }, t.botName),
      t.targetDir ? el('div', { class: 'mono muted' }, t.targetDir) : null
    ),
    el('div', { class: 'check-side' }, el('span', { class: cls }, tx(key)), action)
  )
}

function renderSkill(): HTMLElement {
  if (!skillInfo && !skillLoading) loadSkillInfo()
  const info = skillInfo
  const installed = info?.targets.some((t) => t.status === 'current') ?? false
  const body: (Node | null)[] = [
    el('div', { class: 'muted' }, tx('guide.skill.desc')),
    el('div', { class: 'muted' }, tx('guide.skill.autoUpdate')),
    el('div', { class: 'banner' }, tx('guide.skill.rules')),
    el('div', { class: 'muted' }, tx('guide.skill.optional'))
  ]
  if (!info) {
    body.push(el('div', { class: 'muted' }, tx('panel.loading')))
  } else {
    if (!info.sourceFound) body.push(el('div', { class: 'banner warning' }, tx('guide.skill.noSource')))
    if (info.rules?.outdated) {
      const sections = info.rules.newSections.length > 0 ? info.rules.newSections.join(', ') : tx('guide.skill.rulesNoSections')
      body.push(
        el(
          'div',
          { class: 'banner' },
          tx('guide.skill.rulesOutdated', {
            version: String(info.rules.version ?? 1),
            template: String(info.rules.templateVersion),
            sections
          })
        )
      )
    }
    body.push(
      info.targets.length === 0
        ? el('div', { class: 'muted' }, tx('guide.skill.noBots'))
        : el('ul', { class: 'check-list' }, ...info.targets.map((t) => renderSkillTarget(t, info.sourceFound)))
    )
    if (skillDiff) body.push(renderSkillDiff(skillDiff))
    body.push(
      el(
        'div',
        { class: 'row' },
        button(tx('guide.skill.refresh'), '', () => {
          skillInfo = null
          skillDiff = null
          loadSkillInfo()
        })
      )
    )
  }
  if (skillFeedback) body.push(el('div', { class: `banner ${skillFeedback.tone}` }, skillFeedback.text))
  body.push(
    el(
      'details',
      { class: 'guide-details' },
      el('summary', {}, tx('guide.skill.manualTitle')),
      el('div', { class: 'muted' }, tx('guide.skill.how')),
      el('div', { class: 'muted' }, tx('guide.skill.manual')),
      info?.sourceDir ? el('pre', { class: 'code-block' }, info.sourceDir) : null,
      info ? el('div', { class: 'muted' }, tx('guide.skill.cliPath')) : null,
      info ? el('pre', { class: 'code-block' }, info.cliPath) : null
    )
  )
  return stepCard(tx('guide.skill.title'), stepBadge(installed ? 'done' : 'optional'), ...body)
}

// Step 8
function renderDone(s: PluginStateSnapshot): HTMLElement {
  const checks = s.onboarding.checks
  const ok = checks.filter((c) => c.state === 'ok' || c.state === 'confirmed').length
  const rows: [string, Node | string][] = [
    [tx('guide.done.app'), s.configured ? `${s.domain === 'lark' ? tx('domain.lark') : tx('domain.feishu')} · ${s.appIdMasked}` : tx('guide.app.notConnected')],
    [tx('guide.done.recipient'), s.recipientOpenId ? maskOpenId(s.recipientOpenId) : '—'],
    [tx('guide.done.connection'), wsBadge(s.ws)],
    [
      tx('guide.done.needsYou'),
      s.needsYouEnabled && s.selectedBots.length > 0
        ? tx('guide.done.needsYouOn', { bots: s.selectedBots.join(', ') })
        : tx('guide.done.needsYouOff')
    ],
    [tx('guide.done.outbox'), s.outboxDir],
    [tx('guide.done.test'), s.onboarding.record.testReceivedAt ? tx('guide.done.testOk') : tx('guide.done.testNo')],
    [
      tx('guide.done.routes'),
      s.routes.length > 0 ? s.routes.map((r) => r.name).join(', ') : tx('guide.done.routesNone')
    ],
    [tx('guide.done.checks'), tx('guide.done.checksSummary', { ok, total: checks.length })]
  ]
  const grid = el('div', { class: 'kv-grid' })
  for (const [k, v] of rows) {
    grid.append(el('span', { class: 'muted' }, k), typeof v === 'string' ? el('span', { class: 'mono-soft' }, v) : el('span', {}, v))
  }
  return stepCard(tx('guide.done.title'), stepBadge('done'), el('div', { class: 'muted' }, tx('guide.done.desc')), grid)
}

function renderNav(s: PluginStateSnapshot, step: OnboardingStep): HTMLElement {
  const i = STEPS.indexOf(step)
  const back = i > 0 ? button(tx('guide.back'), '', () => go(STEPS[i - 1] ?? 'welcome')) : null
  let next: HTMLButtonElement
  if (step === 'welcome') {
    next = button(tx('guide.welcome.start'), 'primary', () => go('app'))
  } else if (step === 'done') {
    next = button(tx('guide.done.finish'), 'primary', () => {
      P.feedback = null
      P.mainTab = 'records'
      void runAction(async () => {
        setState(await orca.plugin.request('onboarding.finish'))
      })
    })
  } else {
    next = button(tx('guide.next'), 'primary', () => go(STEPS[i + 1] ?? 'done'), step === 'app' && !s.configured)
  }
  const skip =
    step === 'done'
      ? null
      : button(tx('guide.skip'), 'link-btn subtle', () => {
          P.feedback = null
          void runAction(async () => {
            setState(await orca.plugin.request('onboarding.skip'))
            P.mainTab = 'settings'
          })
        })
  const nav = el('div', { class: 'guide-nav' }, el('div', { class: 'row' }, back, skip), next)
  return el(
    'div',
    { class: 'guide-footer' },
    nav,
    step === 'app' && !s.configured ? el('div', { class: 'muted' }, tx('guide.app.needConfig')) : null
  )
}

export function renderGuide(s: PluginStateSnapshot): HTMLElement {
  const step = s.onboarding.record.step
  if (step !== 'skill') {
    skillInfo = null
    skillFeedback = null
    skillDiff = null
  }
  const body =
    step === 'welcome'
      ? renderWelcome()
      : step === 'app'
        ? renderApp(s)
        : step === 'checks'
          ? renderChecks(s)
          : step === 'settings'
            ? renderSettingsStep(s)
            : step === 'test'
              ? renderTest(s)
              : step === 'routes'
                ? renderRoutesStep(s)
                : step === 'skill'
                ? renderSkill()
                : renderDone(s)
  const header = el(
    'header',
    { class: 'guide-header' },
    el(
      'div',
      { class: 'row-between' },
      el('h1', { class: 'guide-heading' }, tx('guide.title')),
      el('span', { class: 'muted' }, tx('guide.stepOf', { n: STEPS.indexOf(step) + 1, total: STEPS.length }))
    ),
    renderStepper(step)
  )
  const parts: (Node | null)[] = [header, body]
  if (P.feedback) parts.push(el('div', { class: `banner ${P.feedback.tone}` }, P.feedback.text))
  parts.push(renderNav(s, step))
  return el('div', { class: 'guide' }, ...parts)
}
