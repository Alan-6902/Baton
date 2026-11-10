import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
export interface PendingAsk { question: string; options?: string[]; resolve(answer: string): void }
export function Input({ onSubmit, pendingAsk }: { onSubmit(text: string): void; pendingAsk?: PendingAsk }) {
  const [text, setText] = useState('');
  useInput((input, key) => {
    if (pendingAsk?.options?.length) {
      const choice = Number(input) - 1;
      if (input.length === 1 && Number.isInteger(choice) && choice >= 0 && choice < pendingAsk.options.length) { setText(''); pendingAsk.resolve(pendingAsk.options[choice]!); }
      return;
    }
    if (key.return) { if (text.trim()) { pendingAsk ? pendingAsk.resolve(text) : onSubmit(text); setText(''); } }
    else if (key.backspace || key.delete) setText(text.slice(0, -1));
    else if (!key.ctrl && !key.meta) setText(text + input);
  });
  return <Box flexDirection="column" borderStyle="single" paddingX={1}>{pendingAsk ? <><Text bold>{pendingAsk.question}</Text>{pendingAsk.options?.map((option, i) => <Text key={i}>{i + 1}. {option}</Text>)}<Text>{pendingAsk.options?.length ? '按数字选择；普通输入已锁定' : `回答 > ${text}`}</Text></> : <Text>lead &gt; {text}</Text>}</Box>;
}
