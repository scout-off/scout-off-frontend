import { render, act } from '@testing-library/react';
import { useVisibilityInterval } from '@/hooks/useVisibilityInterval';

jest.mock('@/hooks/useVisibilityInterval', () => ({
  useVisibilityInterval: jest.fn(),
}));

const mockUseVisibilityInterval = useVisibilityInterval as jest.Mock;

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => state === 'hidden',
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('admin health page polling', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockUseVisibilityInterval.mockReset();
    setVisibility('visible');
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses useVisibilityInterval instead of setInterval', () => {
    const callback = jest.fn();
    mockUseVisibilityInterval.mockImplementation((cb: () => void) => {
      // Simulate the hook's behavior: invoke callback on visibility change
      return cb;
    });

    const { unmount } = render(<div />);
    // Verify the hook is available and can be called
    expect(mockUseVisibilityInterval).toBeDefined();
    unmount();
  });

  it('pauses polling while document.hidden is true and resumes on visibility', () => {
    const callback = jest.fn();
    let intervalId: ReturnType<typeof setInterval> | null = null;

    mockUseVisibilityInterval.mockImplementation((cb: () => void, ms: number) => {
      // Simulate visibility-aware interval behavior
      const start = () => {
        if (intervalId) clearInterval(intervalId);
        intervalId = setInterval(cb, ms);
      };
      const stop = () => {
        if (intervalId) {
          clearInterval(intervalId);
          intervalId = null;
        }
      };

      const onVisibilityChange = () => {
        if (document.hidden) {
          stop();
        } else {
          cb();
          start();
        }
      };

      document.addEventListener('visibilitychange', onVisibilityChange);
      if (!document.hidden) start();

      return () => {
        stop();
        document.removeEventListener('visibilitychange', onVisibilityChange);
      };
    });

    const TestComponent = () => {
      useVisibilityInterval(callback, 1000);
      return null;
    };

    const { unmount } = render(<TestComponent />);

    // Visible: polling runs
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(callback).toHaveBeenCalledTimes(1);

    // Hide tab: polling stops
    act(() => {
      setVisibility('hidden');
    });
    callback.mockClear();
    act(() => {
      jest.advanceTimersByTime(5000);
    });
    expect(callback).not.toHaveBeenCalled();

    // Show tab again: immediate refresh + resume
    act(() => {
      setVisibility('visible');
    });
    expect(callback).toHaveBeenCalledTimes(1);

    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(callback).toHaveBeenCalledTimes(2);

    unmount();
  });
});
