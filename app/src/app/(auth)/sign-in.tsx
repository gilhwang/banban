import { View, Button, Platform } from 'react-native';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { supabase } from '@/lib/supabase';

// @react-native-google-signin has no web implementation (sponsors only);
// configuring it on web just logs a not-implemented warning.
if (Platform.OS !== 'web') {
  GoogleSignin.configure({
    webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID,
  });
}

export default function SignIn() {
  async function signInWithGoogle() {
    await GoogleSignin.hasPlayServices();
    const { data } = await GoogleSignin.signIn();
    if (data?.idToken) {
      await supabase.auth.signInWithIdToken({ provider: 'google', token: data.idToken });
    }
  }

  return (
    <View>
      <Button title="Continue with Google" onPress={signInWithGoogle} />
    </View>
  );
}
