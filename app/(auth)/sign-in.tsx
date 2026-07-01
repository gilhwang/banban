// app/(auth)/sign-in.tsx
import { View, Button } from 'react-native';
import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { supabase } from '../../lib/supabase';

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