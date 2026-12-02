import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { Product } from '@/api/products';
import { askChesty, type ChestyAnswer, type ChestyContext } from '@/api/chesty';
import { optionParams, type MatchedOption } from '@/api/recommendations';
import { useAuth } from '@/auth/AuthContext';
import { useSignInPrompt } from '@/auth/use-sign-in-prompt';
import { MatchCard } from '@/components/match-card';
import { RankPicker } from '@/components/rank-picker';
import { RatingBreakdown } from '@/components/rating-breakdown';
import { StockAtStores } from '@/components/stock-at-stores';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Brand, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { CRITERIA, rankedCount, type Preferences } from '@/preferences/criteria';
import { describeUnderstood, EXAMPLE_REQUESTS, MAX_REQUEST_LENGTH, rankingFromParam } from '@/search/advanced';
import { useStore } from '@/store/StoreContext';

// The character count only shows once the message gets close to the limit
const SHOW_COUNT_AT = 150;

// One message to Chesty and his answer, which fills in once he replies. A
// re-rank ("What matters most?") updates the answer in place.
type Exchange = {
  id: number;
  text: string;
  // The context it was sent with, so "Try again" sends the same thing
  sentWith: ChestyContext | null;
  status: 'loading' | 'done' | 'error';
  answer: ChestyAnswer | null;
  // The ranking the shown products were ranked by, for "Ranked by: …"
  rankedBy: Preferences | null;
};

// Ask Chesty: a shopping chat. Chesty reads each message (find, refine,
// "cheaper", "show more", small talk) on the server and answers with text,
// products and quick replies. Under his latest set of products, "What matters
// most?" re-ranks them in place.
export default function AdvancedSearchScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const promptSignIn = useSignInPrompt();
  const { store } = useStore();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // Coming back from the results with "Edit search" keeps what was typed and ranked
  const params = useLocalSearchParams<{ q?: string; rank?: string }>();
  const [text, setText] = useState(params.q ?? '');
  // What Chesty remembers between messages (from his last answer)
  const [context, setContext] = useState<ChestyContext | null>(null);
  // "What matters most?", kept for the whole chat
  const [ranking, setRanking] = useState(() => rankingFromParam(params.rank));
  const [prioritiesOpen, setPrioritiesOpen] = useState(false);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const scroll = useRef<ScrollView>(null);
  // The chat area's height, so the newest question can be scrolled to the top
  const [chatHeight, setChatHeight] = useState(0);
  // The question just sent, scrolled to the top once it's laid out
  const scrollToId = useRef<number | null>(null);
  const asked = useRef(0);

  const request = text.trim();
  const ready = request.length > 0;
  const ranked = rankedCount(ranking);
  const busy = exchanges.some((one) => one.status === 'loading');

  // "Price, Rating" in the order they were ranked
  const rankedNames = (value: Preferences) =>
    CRITERIA.filter(({ key }) => value[key] > 0)
      .sort((a, b) => value[a.key] - value[b.key])
      .map(({ label }) => label)
      .join(', ');

  // The box sits on the keyboard while it's up, else above the home indicator
  const [keyboardUp, setKeyboardUp] = useState(false);
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const shown = Keyboard.addListener(showEvent, (event) => {
      // Android can report a "keyboard" that's only a thin bar (or nothing, with
      // a hardware keyboard); only a real on-screen keyboard covers the home
      // indicator, so the box keeps its bottom space otherwise
      if (event.endCoordinates.height < 100) return;
      setKeyboardUp(true);
      // Before the first question, keep Chesty's prompts in view above the box
      if (asked.current === 0) setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 250);
    });
    const hidden = Keyboard.addListener(hideEvent, () => setKeyboardUp(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  const togglePriorities = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setPrioritiesOpen((was) => !was);
  };

  const update = (id: number, change: Partial<Exchange>) =>
    setExchanges((all) => all.map((one) => (one.id === id ? { ...one, ...change } : one)));

  // The context to send: Chesty's last one, with the current ranking
  const contextToSend = (): ChestyContext | null =>
    context ? { ...context, ranking } : ranked > 0 ? ({ ranking } as ChestyContext) : null;

  // Sends one message and fills in Chesty's answer
  const ask = (id: number, message: string, sentWith: ChestyContext | null) => {
    update(id, { status: 'loading', answer: null });
    askChesty(message, sentWith, { signedIn: !!user, storeId: store?.store_id })
      .then((answer) => {
        update(id, { status: 'done', answer, rankedBy: answer.can_rank ? answer.context.ranking : null });
        setContext(answer.context);
      })
      .catch(() => update(id, { status: 'error' }));
  };

  // Shows the message in the chat and Chesty starts working on it
  const send = (message: string) => {
    const typed = message.trim();
    if (!typed || busy) return;
    Keyboard.dismiss();
    const id = Date.now();
    const sentWith = contextToSend();
    setExchanges((all) => [...all, { id, text: typed, sentWith, status: 'loading', answer: null, rankedBy: null }]);
    asked.current += 1;
    scrollToId.current = id;
    setText('');
    setPrioritiesOpen(false);
    ask(id, typed, sentWith);
  };

  // "What matters most?" changed: re-rank the latest products in place
  const rerank = (id: number) => {
    if (!context || busy) return;
    const sentWith = { ...context, ranking };
    setPrioritiesOpen(false);
    update(id, { status: 'loading' });
    askChesty('', sentWith, { signedIn: !!user, storeId: store?.store_id, rerun: true })
      .then((answer) => {
        update(id, { status: 'done', answer, rankedBy: ranking });
        setContext(answer.context);
      })
      .catch(() => update(id, { status: 'error' }));
  };

  // A different store (e.g. "Shop here" in a stock box): ask Chesty's latest
  // answer again, so its prices and stock are for the new store
  const storeId = store?.store_id;
  const lastStore = useRef(storeId);
  useEffect(() => {
    if (lastStore.current === storeId) return;
    lastStore.current = storeId;
    const latest = exchanges[exchanges.length - 1];
    if (latest && latest.status === 'done') ask(latest.id, latest.text, latest.sentWith);
    // Only when the store changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);

  // Clears the chat; the ranking stays, like Chesty's own "Start over"
  const newChat = () => {
    setExchanges([]);
    setContext(null);
    setText('');
    setPrioritiesOpen(false);
    asked.current = 0;
    scroll.current?.scrollTo({ y: 0, animated: false });
  };

  // Puts the question just sent at the top, with Chesty's answer filling in under it
  const placeExchange = (id: number, y: number) => {
    if (scrollToId.current !== id) return;
    scrollToId.current = null;
    scroll.current?.scrollTo({ y: Math.max(0, y - Spacing.three), animated: true });
  };

  // Under Chesty's latest products: rank what matters, then Apply re-ranks them
  const priorityPicker = (exchangeId: number) => (
    <ThemedView type="card" style={[styles.priorities, { borderColor: theme.border }]}>
      <Pressable
        onPress={togglePriorities}
        accessibilityRole="button"
        accessibilityState={{ expanded: prioritiesOpen }}
        accessibilityLabel="Fine-tune these: what matters most?"
        style={({ pressed }) => [styles.prioritiesTop, pressed && styles.pressed]}>
        <View style={styles.prioritiesText}>
          <ThemedText type="smallBold">Fine-tune these: what matters most?</ThemedText>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {ranked > 0 ? rankedNames(ranking) : 'Optional. Tap to choose'}
          </ThemedText>
        </View>
        <SymbolView
          name={{
            ios: prioritiesOpen ? 'chevron.up' : 'chevron.down',
            android: prioritiesOpen ? 'expand_less' : 'expand_more',
            web: prioritiesOpen ? 'expand_less' : 'expand_more',
          }}
          size={16}
          tintColor={theme.textSecondary}
        />
      </Pressable>
      {prioritiesOpen && (
        <View style={styles.prioritiesBody}>
          <ThemedText type="small" themeColor="textSecondary">
            Tap in order. Anything you don’t pick counts equally.
          </ThemedText>
          <RankPicker value={ranking} onChange={setRanking} compact />
          <Pressable
            onPress={() => rerank(exchangeId)}
            disabled={busy}
            accessibilityRole="button"
            style={({ pressed }) => [styles.applyButton, (pressed || busy) && styles.pressed]}>
            <ThemedText style={styles.applyText}>Apply</ThemedText>
          </Pressable>
        </View>
      )}
    </ThemedView>
  );

  // Quick replies: tapping one sends it
  const chips = (labels: string[]) => (
    <View style={styles.suggestions}>
      {labels.map((label) => (
        <Pressable
          key={label}
          onPress={() => send(label)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Send: ${label}`}
          style={({ pressed }) => (pressed || busy) && styles.pressed}>
          <ThemedView type="card" style={[styles.suggestion, { borderColor: theme.link }]}>
            <ThemedText type="small" themeColor="link">
              {label}
            </ThemedText>
          </ThemedView>
        </Pressable>
      ))}
    </View>
  );

  // A button under an answer: open its screen, or sign in
  const openLink = (href: string) => {
    if (href === 'sign-in') {
      void promptSignIn('Sign in so Chesty can save to your Likes and shopping lists.');
      return;
    }
    router.push(href as Href);
  };

  // Back from the product returns to this chat, answers and all
  // Opens on the color/size that matched ("blue shoes" opens on Navy)
  const openProduct = (product: Product, option?: MatchedOption) => {
    router.push(
      `/product/${product.product_id}?from=${encodeURIComponent('/advanced-search')}&via=recommendation${optionParams(option)}` as Href,
    );
  };

  return (
    <ThemedView style={styles.container}>
      <ScreenHeader
        title="Ask Chesty"
        eyebrow="Shopping assistant"
        fallback="/"
        compact
        right={
          exchanges.length > 0 ? (
            <Pressable
              onPress={newChat}
              accessibilityRole="button"
              accessibilityLabel="Start a new chat"
              hitSlop={8}
              style={({ pressed }) => [styles.newChat, pressed && styles.pressed]}>
              <ThemedText type="smallBold" style={styles.newChatText}>
                New chat
              </ThemedText>
            </Pressable>
          ) : null
        }
      />

      {/* Lifts the message box above the keyboard on both platforms. It only
          adds the space the keyboard actually covers, so a phone that already
          shrinks the screen for the keyboard isn't lifted twice. */}
      <KeyboardAvoidingView style={styles.container} behavior="padding">
        <ScrollView
          ref={scroll}
          // Full width, so the scroll bar sits at the screen's edge
          style={styles.container}
          onLayout={(event) => setChatHeight(event.nativeEvent.layout.height)}
          contentContainerStyle={[styles.chat, styles.column]}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive">
          <ChestySays>
            {"Hey, I'm Chesty! What are you looking for? Tell me in your own words, like what it's for, a color or size, and your budget."}
          </ChestySays>

          {exchanges.length === 0 && chips(EXAMPLE_REQUESTS)}

          {exchanges.map((exchange, index) => {
            const latest = index === exchanges.length - 1;
            const answer = exchange.answer;
            return (
              <View
                key={exchange.id}
                onLayout={(event) => placeExchange(exchange.id, event.nativeEvent.layout.y)}
                // The latest question gets at least a screen of room, so it can
                // sit at the top even before Chesty's answer fills in
                style={[styles.exchange, latest && { minHeight: Math.max(0, chatHeight - Spacing.four * 2) }]}>
                <View style={styles.youRow}>
                  <View style={styles.youBubble}>
                    <ThemedText style={styles.youText}>{exchange.text}</ThemedText>
                  </View>
                </View>
                <ChestyReply
                  exchange={exchange}
                  rankedBy={exchange.rankedBy ? rankedNames(exchange.rankedBy) : ''}
                  onRetry={() => ask(exchange.id, exchange.text, exchange.sentWith)}
                  onOpen={openProduct}
                />
                {/* "View list ›", "See full comparison ›", "Sign in ›" */}
                {exchange.status === 'done' && (exchange.answer?.links.length ?? 0) > 0 && (
                  <View style={styles.links}>
                    {exchange.answer!.links.map((link) => (
                      <Pressable
                        key={link.label}
                        onPress={() => openLink(link.href)}
                        accessibilityRole="link"
                        hitSlop={8}
                        style={({ pressed }) => pressed && styles.pressed}>
                        <ThemedText type="linkPrimary">{`${link.label} ›`}</ThemedText>
                      </Pressable>
                    ))}
                  </View>
                )}
                {/* Under the latest answer: re-rank its products, then quick replies */}
                {latest && exchange.status === 'done' && answer && (
                  <>
                    {answer.can_rank && priorityPicker(exchange.id)}
                    {answer.suggestions.length > 0 && chips(answer.suggestions)}
                  </>
                )}
              </View>
            );
          })}
        </ScrollView>

        {/* The message box, pinned at the bottom like a chat app */}
        <View
          style={[
            styles.composerWrap,
            { borderTopColor: theme.border, paddingBottom: keyboardUp ? Spacing.two : insets.bottom + Spacing.two },
          ]}>
          <View style={[styles.composer, styles.column]}>
            <View style={[styles.box, { backgroundColor: theme.card, borderColor: theme.border }]}>
              <TextInput
                value={text}
                onChangeText={setText}
                placeholder="Message Chesty"
                placeholderTextColor={theme.textSecondary}
                multiline
                maxLength={MAX_REQUEST_LENGTH}
                accessibilityLabel="Message Chesty"
                style={[styles.input, { color: theme.text }]}
              />
              {text.length >= SHOW_COUNT_AT && (
                <ThemedText type="small" themeColor="textSecondary" style={styles.counter}>
                  {`${text.length}/${MAX_REQUEST_LENGTH}`}
                </ThemedText>
              )}
            </View>
            <Pressable
              onPress={() => send(request)}
              disabled={!ready || busy}
              accessibilityRole="button"
              accessibilityLabel="Send to Chesty"
              style={({ pressed }) => [
                styles.send,
                { backgroundColor: ready && !busy ? Brand.red : theme.backgroundElement },
                pressed && styles.pressed,
              ]}>
              <SymbolView
                name={{ ios: 'arrow.up', android: 'arrow_upward', web: 'arrow_upward' }}
                size={18}
                weight="bold"
                tintColor={ready && !busy ? '#ffffff' : theme.textSecondary}
              />
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </ThemedView>
  );
}

// Chesty's reply to one message: working on it, his answer (with any
// products), or a problem with a retry
function ChestyReply({
  exchange,
  rankedBy,
  onRetry,
  onOpen,
}: {
  exchange: Exchange;
  rankedBy: string;
  onRetry: () => void;
  onOpen: (product: Product, option?: MatchedOption) => void;
}) {
  const theme = useTheme();
  const { status, answer } = exchange;

  if (status === 'loading') {
    return (
      <ChestySays>
        <View style={styles.thinking}>
          <ActivityIndicator size="small" />
          <ThemedText style={styles.chestyText}>On it…</ThemedText>
        </View>
      </ChestySays>
    );
  }

  if (status === 'error' || !answer) {
    return (
      <ChestySays>
        <View style={styles.bubbleStack}>
          <ThemedText style={styles.chestyText}>
            {"Sorry, I couldn't reach the product server. Check your connection and try again."}
          </ThemedText>
          <Pressable onPress={onRetry} hitSlop={8} style={({ pressed }) => pressed && styles.pressed}>
            <ThemedText type="linkPrimary">Try again</ThemedText>
          </Pressable>
        </View>
      </ChestySays>
    );
  }

  // How the search was read, e.g. ["Under $175", "Waterproof", "Navy"]
  const understood = answer.best_matches.length > 0 ? describeUnderstood(answer.understood) : [];

  return (
    <View style={styles.answer}>
      <ChestySays wide={!!answer.rating || (answer.comparison?.length ?? 0) > 0}>
        <View style={styles.bubbleStack}>
          <ThemedText style={styles.chestyText}>{answer.reply}</ThemedText>
          {/* "Compare the first two": each product with its pros (✓) and cons (✕) */}
          {(answer.comparison ?? []).map((item) => (
            <View key={item.product_id} style={styles.compareItem}>
              <View style={styles.compareName}>
                <ThemedText type="smallBold" style={styles.compareNameText}>
                  {item.name}
                </ThemedText>
                {item.best && (
                  <View style={styles.bestTag}>
                    <ThemedText type="small" style={styles.bestTagText}>
                      Best pick
                    </ThemedText>
                  </View>
                )}
              </View>
              {item.pros.map((pro) => (
                <ThemedText key={`pro-${pro}`} type="small" themeColor="success">{`✓  ${pro}`}</ThemedText>
              ))}
              {item.cons.map((con) => (
                <ThemedText key={`con-${con}`} type="small" themeColor="textSecondary">{`✕  ${con}`}</ThemedText>
              ))}
            </View>
          ))}
          {/* "What's the rating?": the same breakdown as the AI Product Analysis */}
          {answer.rating && (
            <View style={styles.ratingBox}>
              <RatingBreakdown
                average={answer.rating.average}
                total={answer.rating.total}
                distribution={answer.rating.distribution}
                compact
              />
            </View>
          )}
          {understood.length > 0 && (
            <View style={styles.understood}>
              {understood.map((label) => (
                <View key={label} style={[styles.understoodChip, { borderColor: theme.link }]}>
                  <ThemedText type="small" themeColor="link">
                    {label}
                  </ThemedText>
                </View>
              ))}
            </View>
          )}
          {rankedBy !== '' && (
            <ThemedText type="small" themeColor="textSecondary">{`Ranked by: ${rankedBy}`}</ThemedText>
          )}
        </View>
      </ChestySays>

      {/* "Is it in stock?": the shopper's store and the nearest one with stock */}
      {answer.stock_product_id != null && <StockAtStores productId={answer.stock_product_id} />}

      {/* Ranked results get #1, #2…; a product asked about is just its card */}
      {answer.best_matches.map((item, index) => (
        <MatchCard
          key={item.product.product_id}
          item={item}
          rank={answer.can_rank ? index + 1 : undefined}
          onOpen={onOpen}
        />
      ))}

      {answer.for_you && (
        <>
          <ChestySays>Based on your likes and preferences, you might also like this one:</ChestySays>
          <MatchCard item={answer.for_you} onOpen={onOpen} highlight />
        </>
      )}
    </View>
  );
}

// One of Chesty's chat bubbles, with his face on the left
// wide: the bubble takes the full width, for the rating breakdown's bars
function ChestySays({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <View style={[styles.chestyRow, wide && styles.chestyRowWide]}>
      <View style={styles.face}>
        <Image source={require('@/assets/images/chesty.png')} style={styles.faceImage} resizeMode="contain" />
      </View>
      <ThemedView type="backgroundElement" style={[styles.chestyBubble, wide && styles.chestyBubbleWide]}>
        {typeof children === 'string' ? <ThemedText style={styles.chestyText}>{children}</ThemedText> : children}
      </ThemedView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  column: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
  },
  chat: {
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.four,
    paddingBottom: Spacing.four,
    gap: Spacing.three,
  },
  chestyRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.two,
    // Room on the right, but not so much that longer replies get squeezed
    paddingRight: Spacing.four,
  },
  face: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Brand.navy,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  faceImage: {
    width: 32,
    height: 32,
    marginTop: 6,
  },
  chestyBubble: {
    flexShrink: 1,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    borderRadius: 18,
    borderBottomLeftRadius: 4,
  },
  chestyText: {
    fontSize: 16,
    lineHeight: 22,
  },
  // Lined up under Chesty's bubble, past his face
  suggestions: {
    gap: Spacing.two,
    alignItems: 'flex-start',
    paddingLeft: 36 + Spacing.two,
    marginTop: -Spacing.one,
  },
  suggestion: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  priorities: {
    marginLeft: 36 + Spacing.two,
    marginTop: -Spacing.one,
    borderWidth: 1,
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.three,
  },
  prioritiesTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two + Spacing.half,
  },
  prioritiesText: {
    flex: 1,
    gap: Spacing.half,
  },
  prioritiesBody: {
    gap: Spacing.two,
    paddingBottom: Spacing.three,
  },
  exchange: {
    gap: Spacing.three,
  },
  answer: {
    gap: Spacing.two,
  },
  thinking: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
  },
  bubbleStack: {
    gap: Spacing.two,
  },
  understood: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.one,
  },
  understoodChip: {
    paddingVertical: Spacing.half,
    paddingHorizontal: Spacing.two + Spacing.half,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  youRow: {
    alignItems: 'flex-end',
    paddingLeft: Spacing.six,
  },
  // The shopper's messages: navy, on the right
  youBubble: {
    backgroundColor: Brand.navy,
    paddingVertical: Spacing.two + Spacing.half,
    paddingHorizontal: Spacing.three,
    borderRadius: 18,
    borderBottomRightRadius: 4,
  },
  youText: {
    color: '#ffffff',
    fontSize: 16,
    lineHeight: 22,
  },
  composerWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.two,
    paddingHorizontal: Spacing.three,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.two,
  },
  box: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 22,
    paddingHorizontal: Spacing.three,
    minHeight: 44,
    justifyContent: 'center',
  },
  input: {
    fontSize: 16,
    maxHeight: 120,
    paddingTop: Spacing.two + Spacing.half,
    paddingBottom: Spacing.two + Spacing.half,
  },
  counter: {
    alignSelf: 'flex-end',
    paddingBottom: Spacing.one,
  },
  send: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Lined up under Chesty's bubble, past his face
  links: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.four,
    paddingLeft: 36 + Spacing.two,
  },
  compareItem: {
    gap: Spacing.half,
  },
  compareName: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: Spacing.two,
  },
  compareNameText: {
    fontSize: 16,
  },
  bestTag: {
    backgroundColor: Brand.red,
    borderRadius: Radius.small,
    paddingHorizontal: Spacing.two,
    paddingVertical: 2,
  },
  bestTagText: {
    color: '#ffffff',
    fontWeight: '700',
  },
  ratingBox: {
    width: '100%',
  },
  chestyRowWide: {
    paddingRight: 0,
  },
  chestyBubbleWide: {
    flex: 1,
  },
  applyButton: {
    alignSelf: 'flex-start',
    backgroundColor: Brand.navy,
    borderRadius: Radius.small,
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.four,
  },
  applyText: {
    color: '#ffffff',
    fontWeight: '700',
  },
  newChat: {
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.two,
    borderRadius: Radius.small,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.5)',
  },
  newChatText: {
    color: '#ffffff',
  },
  pressed: {
    opacity: 0.6,
  },
});
