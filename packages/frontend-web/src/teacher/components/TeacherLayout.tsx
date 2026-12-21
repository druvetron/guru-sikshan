import { ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { MessageCircleQuestion, ClipboardList, Settings, GraduationCap, Sprout } from 'lucide-react';
import { cn } from '@/lib/utils';

interface MobileLayoutProps {
  children: ReactNode;
  showNav?: boolean;
}

const navItems = [
  { path: '/assistant', icon: MessageCircleQuestion, label: 'Ask' },
  { path: '/assistant/training', icon: GraduationCap, label: 'Training' },
  { path: '/assistant/history', icon: ClipboardList, label: 'History' },
  { path: '/assistant/growth', icon: Sprout, label: 'Growth' },
  { path: '/assistant/settings', icon: Settings, label: 'Settings' },
];

function isActive(pathname: string, path: string) {
  if (path === '/assistant') return pathname === '/assistant' || pathname.startsWith('/assistant/s/');
  return pathname === path || pathname.startsWith(path + '/');
}

/** Teacher pages: phone-first, with a bottom bar on phones and a top bar on wider screens. */
export function MobileLayout({ children, showNav = true }: MobileLayoutProps) {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <div className="flex min-h-screen flex-col bg-background">
      {showNav && (
        <header className="sticky top-0 z-40 hidden border-b border-border bg-card/95 backdrop-blur-sm md:block">
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-6">
            <button onClick={() => navigate('/assistant')} className="flex items-center gap-2 font-semibold text-primary">
              <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-sm text-primary-foreground">GS</span>
              Guru Sikshan
            </button>
            <nav className="flex items-center gap-1">
              {navItems.map((item) => (
                <button
                  key={item.path}
                  onClick={() => navigate(item.path)}
                  className={cn(
                    'flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                    isActive(location.pathname, item.path)
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                  )}
                >
                  <item.icon className="h-4 w-4" />
                  {item.label}
                </button>
              ))}
            </nav>
          </div>
        </header>
      )}

      <main className={cn('flex-1', showNav && 'pb-20 md:pb-0')}>{children}</main>

      {showNav && (
        <nav className="fixed bottom-0 left-0 right-0 z-50 border-t border-border bg-card/95 backdrop-blur-sm md:hidden">
          <div className="mx-auto flex max-w-lg items-center justify-around px-2 py-2">
            {navItems.map((item) => {
              const active = isActive(location.pathname, item.path);
              return (
                <button
                  key={item.path}
                  onClick={() => navigate(item.path)}
                  className={cn(
                    'flex min-w-[56px] flex-col items-center gap-1 rounded-lg px-2 py-1.5 transition-colors',
                    active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  <item.icon className={cn('h-6 w-6 transition-transform', active && 'scale-110')} />
                  <span className="text-xs font-medium">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

export default MobileLayout;
