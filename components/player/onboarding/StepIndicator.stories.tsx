import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from '@storybook/test';
import StepIndicator from './StepIndicator';

const meta: Meta<typeof StepIndicator> = {
  title: 'Components/Player/Onboarding/StepIndicator',
  component: StepIndicator,
  tags: ['autodocs'],
  args: {
    currentStep: 1,
  },
};

export default meta;
type Story = StoryObj<typeof StepIndicator>;

/** Asserts the current step is marked with aria-current="step". */
const assertCurrentStep = async (
  canvasElement: HTMLElement,
  expectedLabel: RegExp,
) => {
  const canvas = within(canvasElement);
  const current = canvasElement.querySelector('[aria-current="step"]');
  await expect(current).not.toBeNull();
  await expect(current).toHaveAttribute('aria-current', 'step');
  await expect(current).toHaveAccessibleName(expectedLabel);
};

export const FirstStepActive: Story = {
  args: { currentStep: 1 },
  play: async ({ canvasElement }) => {
    await assertCurrentStep(canvasElement, /Step 1 of 3: Personal Info/);
  },
};

export const MiddleStepActive: Story = {
  args: { currentStep: 2 },
  play: async ({ canvasElement }) => {
    await assertCurrentStep(canvasElement, /Step 2 of 3: Highlight Reel/);
  },
};

export const LastStepActive: Story = {
  args: { currentStep: 3 },
  play: async ({ canvasElement }) => {
    await assertCurrentStep(canvasElement, /Step 3 of 3: Review & Confirm/);
  },
};

/** Narrow mobile viewport (360px) to check the indicator fits without overflow. */
export const MobileViewport: Story = {
  args: { currentStep: 2 },
  parameters: {
    viewport: {
      defaultViewport: 'iphone5',
    },
  },
  play: async ({ canvasElement }) => {
    await assertCurrentStep(canvasElement, /Step 2 of 3: Highlight Reel/);
  },
};
