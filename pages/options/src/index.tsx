import './index.css';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Options from '@src/Options';
import Grant from '@src/Grant';
import Consent from '@src/Consent';
import Welcome from '@src/Welcome';
import Computer from '@src/Computer';

const App = () => {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const onChange = () => {
      setHash(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

  if (hash.startsWith('#grant')) return <Grant />;
  if (hash === '#consent') return <Consent />;
  if (hash === '#welcome') return <Welcome />;
  if (hash === '#computer') return <Computer />;
  return <Options advanced={hash === '#advanced'} />;
};

const container = document.getElementById('app-container');
if (!container) {
  throw new Error('Could not find #app-container');
}
createRoot(container).render(<App />);
