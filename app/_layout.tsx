import { GoogleSignin } from '@react-native-google-signin/google-signin';
import { supabase } from '../lib/supabase'; // the client from step 2

GoogleSignin.configure({
  webClientId: 'YOUR_WEB_CLIENT_ID.apps.googleusercontent.com',
});

async function signInWithGoogle() {
  await GoogleSignin.hasPlayServices();
  const { data } = await GoogleSignin.signIn();
  if (data?.idToken) {
    await supabase.auth.signInWithIdToken({ provider: 'google', token: data.idToken });
  }
}