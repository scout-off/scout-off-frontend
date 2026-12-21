'use client';

import {
  forwardRef,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  formatNationality,
  getCountryOptions,
  matchesCountryQuery,
} from '@/lib/countries';
import { mergeDescribedBy } from './fieldProps';

export interface CountryComboboxProps {
  id?: string;
  label: string;
  /** ISO 3166-1 alpha-2 code, or legacy free text from an existing profile. */
  value: string;
  /** BCP 47 locale used to localize country names (e.g. "en", "fr", "sw"). */
  locale: string;
  onChange: (code: string) => void;
  onBlur?: () => void;
  error?: string;
  hint?: string;
  placeholder?: string;
  disabled?: boolean;
}

/**
 * Accessible, searchable country combobox (issue #1868). Stores ISO 3166-1
 * alpha-2 codes while rendering localized country names via
 * `Intl.DisplayNames`. Legacy free-text values are shown as-is until the user
 * picks a country.
 */
const CountryCombobox = forwardRef<HTMLInputElement, CountryComboboxProps>(
  function CountryCombobox(
    {
      id: idProp,
      label,
      value,
      locale,
      onChange,
      onBlur,
      error,
      hint,
      placeholder,
      disabled = false,
    },
    ref,
  ) {
    const generatedId = useId();
    const id = idProp ?? generatedId;
    const listboxId = `${id}-listbox`;
    const hintId = hint ? `${id}-hint` : undefined;
    const errorId = error ? `${id}-error` : undefined;

    const options = useMemo(() => getCountryOptions(locale), [locale]);
    const selectedName = value ? formatNationality(value, locale) : '';

    const [query, setQuery] = useState(selectedName);
    const [open, setOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(-1);
    const containerRef = useRef<HTMLDivElement>(null);

    // Keep the input text in sync when the value or locale changes externally.
    useEffect(() => {
      setQuery(selectedName);
    }, [selectedName]);

    const filtered = useMemo(
      () => options.filter((o) => matchesCountryQuery(o, query)),
      [options, query],
    );

    const activeOption =
      open && activeIndex >= 0 ? filtered[activeIndex] : undefined;

    const selectOption = (code: string) => {
      onChange(code);
      setQuery(formatNationality(code, locale));
      setOpen(false);
      setActiveIndex(-1);
    };

    const close = () => {
      setOpen(false);
      setActiveIndex(-1);
      // Restore the committed value's label when the user abandons a search.
      setQuery(selectedName);
    };

    useEffect(() => {
      if (!open) return;
      const onPointerDown = (event: MouseEvent) => {
        if (!containerRef.current?.contains(event.target as Node)) close();
      };
      document.addEventListener('mousedown', onPointerDown);
      return () => document.removeEventListener('mousedown', onPointerDown);
    });

    const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
      switch (event.key) {
        case 'ArrowDown': {
          event.preventDefault();
          if (!open) {
            setOpen(true);
            setActiveIndex(0);
          } else {
            setActiveIndex((i) => Math.min(i + 1, filtered.length - 1));
          }
          break;
        }
        case 'ArrowUp': {
          event.preventDefault();
          if (!open) {
            setOpen(true);
            setActiveIndex((i) => Math.max(i - 1, 0));
          } else {
            setActiveIndex((i) => Math.max(i - 1, 0));
          }
          break;
        }
        case 'Home': {
          if (open) {
            event.preventDefault();
            setActiveIndex(0);
          }
          break;
        }
        case 'End': {
          if (open) {
            event.preventDefault();
            setActiveIndex(filtered.length - 1);
          }
          break;
        }
        case 'Enter': {
          if (open && activeOption) {
            event.preventDefault();
            selectOption(activeOption.code);
          }
          break;
        }
        case 'Escape': {
          if (open) {
            event.preventDefault();
            close();
          }
          break;
        }
        case 'Tab': {
          if (open) close();
          break;
        }
        default:
          break;
      }
    };

    const describedBy = mergeDescribedBy(
      hintId,
      errorId,
      open ? listboxId : undefined,
    );

    return (
      <div className="space-y-1" ref={containerRef}>
        <label
          htmlFor={id}
          className="block text-sm font-medium text-gray-700 dark:text-gray-300"
        >
          {label}
        </label>
        <div className="relative">
          <input
            ref={ref}
            id={id}
            type="text"
            role="combobox"
            className={`input${error ? ' border-red-500' : ''}`}
            value={query}
            placeholder={placeholder}
            autoComplete="off"
            disabled={disabled}
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              activeOption ? `${id}-option-${activeOption.code}` : undefined
            }
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
              setActiveIndex(0);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              onBlur?.();
            }}
            onKeyDown={handleKeyDown}
          />
          {open && (
            <ul
              id={listboxId}
              role="listbox"
              aria-label={label}
              className="absolute z-20 mt-1 max-h-60 w-full overflow-auto rounded-md border border-gray-300 bg-white py-1 text-sm shadow-lg dark:border-gray-700 dark:bg-gray-900"
            >
              {filtered.length === 0 ? (
                <li className="px-3 py-2 text-gray-500" role="presentation">
                  No countries found
                </li>
              ) : (
                filtered.map((option, index) => (
                  <li
                    key={option.code}
                    id={`${id}-option-${option.code}`}
                    role="option"
                    aria-selected={option.code === value}
                    className={`cursor-pointer px-3 py-2 text-gray-900 dark:text-gray-100${
                      index === activeIndex ? ' bg-blue-100 dark:bg-blue-900' : ''
                    }`}
                    onMouseDown={(event) => {
                      // Prevent the input blur from closing before selection.
                      event.preventDefault();
                      selectOption(option.code);
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                  >
                    {option.name}
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
        {hint && (
          <p id={hintId} className="text-sm text-gray-500 dark:text-gray-400">
            {hint}
          </p>
        )}
        {error && (
          <p id={errorId} role="alert" className="text-sm text-red-500">
            {error}
          </p>
        )}
      </div>
    );
  },
);

export default CountryCombobox;
