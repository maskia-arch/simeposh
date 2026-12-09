import Image from 'next/image';
import { getServerLocale } from '@/lib/i18n/server';
import type { LocaleCode } from '@/lib/i18n/config';

const EXPIRED_TEXTS: Record<
  LocaleCode,
  { title: string; desc: string; dashboard: string; telegram: string }
> = {
  de: {
    title: 'Link abgelaufen',
    desc: 'Dieser Einrichtungslink ist ungültig oder abgelaufen. Deine eSIM findest du jederzeit in deinem Konto.',
    dashboard: 'Zum Dashboard',
    telegram: 'Support über Telegram',
  },
  en: {
    title: 'Link expired',
    desc: 'This setup link is invalid or has expired. You can find your eSIM anytime in your account.',
    dashboard: 'Go to Dashboard',
    telegram: 'Support via Telegram',
  },
  fr: {
    title: 'Lien expiré',
    desc: 'Ce lien de configuration est invalide ou a expiré. Vous pouvez retrouver votre eSIM à tout moment dans votre compte.',
    dashboard: 'Accéder au tableau de bord',
    telegram: 'Assistance via Telegram',
  },
  es: {
    title: 'Enlace caducado',
    desc: 'Este enlace de configuración no es válido o ha caducado. Puedes encontrar tu eSIM en cualquier momento en tu cuenta.',
    dashboard: 'Ir al panel',
    telegram: 'Soporte vía Telegram',
  },
  it: {
    title: 'Link scaduto',
    desc: 'Questo link di configurazione non è valido o è scaduto. Puoi trovare la tua eSIM in qualsiasi momento nel tuo account.',
    dashboard: 'Vai alla dashboard',
    telegram: 'Supporto via Telegram',
  },
  nl: {
    title: 'Link verlopen',
    desc: 'Deze installatielink is ongeldig of verlopen. Je kunt je eSIM op elk moment in je account vinden.',
    dashboard: 'Naar dashboard',
    telegram: 'Ondersteuning via Telegram',
  },
  pl: {
    title: 'Link wygasł',
    desc: 'Ten link konfiguracyjny jest nieprawidłowy lub wygasł. Swoją kartę eSIM możesz znaleźć w każdej chwili na swoim koncie.',
    dashboard: 'Przejdź do panelu',
    telegram: 'Pomoc przez Telegram',
  },
  pt: {
    title: 'Ligação expirada',
    desc: 'Esta ligação de configuração é inválida ou expirou. Pode encontrar o seu eSIM a qualquer momento na sua conta.',
    dashboard: 'Ir para o painel',
    telegram: 'Apoio via Telegram',
  },
  tr: {
    title: 'Bağlantının süresi doldu',
    desc: "Bu kurulum bağlantısı geçersiz veya süresi doldu. eSIM'inizi istediğiniz zaman hesabınızda bulabilirsiniz.",
    dashboard: 'Panele git',
    telegram: 'Telegram üzerinden Destek',
  },
  sv: {
    title: 'Länken har gått ut',
    desc: 'Den här installationslänken är ogiltig eller har gått ut. Du hittar alltid ditt eSIM på ditt konto.',
    dashboard: 'Gå till instrumentpanelen',
    telegram: 'Support via Telegram',
  },
  da: {
    title: 'Linket er udløbet',
    desc: 'Dette installationslink er ugyldigt eller udløbet. Du kan altid finde dit eSIM på din konto.',
    dashboard: 'Gå til kontrolpanelet',
    telegram: 'Support via Telegram',
  },
  fi: {
    title: 'Linkki on vanhentunut',
    desc: 'Tämä asennuslinkki on virheellinen tai vanhentunut. Löydät eSIM-korttisi milloin tahansa tililtäsi.',
    dashboard: 'Siirry hallintapaneeliin',
    telegram: 'Tuki Telegramissa',
  },
  cs: {
    title: 'Platnost odkazu vypršela',
    desc: 'Tento instalační odkaz je neplatný nebo jeho platnost vypršela. Svou eSIM najdete kdykoli ve svém účtu.',
    dashboard: 'Přejít na nástěnku',
    telegram: 'Podpora přes Telegram',
  },
  ro: {
    title: 'Link expirat',
    desc: 'Acest link de configurare este invalid sau a expirat. Vă puteți găsi oricând eSIM-ul în contul dvs.',
    dashboard: 'Mergi la panou',
    telegram: 'Asistență prin Telegram',
  },
  hu: {
    title: 'A link lejárt',
    desc: 'Ez a beállítási link érvénytelen vagy lejárt. Az eSIM-kártyáját bármikor megtalálja a fiókjában.',
    dashboard: 'Ugrás a vezérlőpultra',
    telegram: 'Támogatás Telegramon',
  },
};

export default async function SetupTokenNotFound() {
  const locale = await getServerLocale();
  const t = EXPIRED_TEXTS[locale] || EXPIRED_TEXTS.de;
  const dashHref = locale === 'de' ? 'https://puresim.net/dashboard' : `https://puresim.net/${locale}/dashboard`;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <header className="border-b border-slate-800/80 bg-slate-900/60 px-6 py-4">
        <div className="mx-auto flex max-w-4xl items-center justify-between">
          <a href="https://puresim.net/" className="inline-flex min-h-[44px] items-center gap-2 font-extrabold text-xl text-[#2563eb]">
            <Image src="/logo.webp" alt="PureSim Logo" width={28} height={28} className="h-7 w-7 object-contain" />
            <span>PureSim</span>
          </a>
          <a
            href="https://t.me/autoacts"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[44px] items-center text-xs font-semibold text-slate-300 hover:text-white transition-colors"
          >
            {t.telegram} ↗
          </a>
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-16 text-center">
        <div className="w-full max-w-md rounded-3xl border border-slate-800 bg-slate-900/80 p-8 shadow-xl">
          <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-500/30 bg-amber-500/10 text-amber-400">
            <svg className="h-7 w-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-white mb-2">{t.title}</h1>
          <p className="text-sm text-slate-300 leading-relaxed mb-7">{t.desc}</p>
          <div className="flex flex-col gap-3">
            <a
              href={dashHref}
              className="inline-flex min-h-[48px] items-center justify-center rounded-xl bg-[#2563eb] px-5 py-3 text-sm font-bold text-white hover:bg-[#1d4ed8] transition-colors"
            >
              {t.dashboard}
            </a>
            <a
              href="https://t.me/autoacts"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-5 py-3 text-sm font-semibold text-slate-200 hover:bg-slate-700 transition-colors"
            >
              <span>{t.telegram}</span>
              <span aria-hidden="true">↗</span>
            </a>
          </div>
        </div>
      </main>
    </div>
  );
}
