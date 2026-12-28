package dev.hsichen.ontrack;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import java.time.ZonedDateTime;
import org.json.JSONObject;

/** An inexact widget alarm can be late. Resolve the displayed train again at tap time. */
public class WidgetShareActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    try {
      var snapshot =
          new JSONObject(getSharedPreferences("ontrack_native", 0).getString("widget", "{}"));
      for (String key : new String[] {"originId", "destinationId", "date"})
        if (!snapshot.optString(key).equals(getIntent().getStringExtra(key))) return;
      var trains = TrainWidget.nextTrains(snapshot, ZonedDateTime.now(TrainWidget.TAIPEI));
      if (trains.isEmpty() ||
          !trains.get(0).optString("trainNo").equals(getIntent().getStringExtra("trainNo"))) return;
      Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain")
          .putExtra(Intent.EXTRA_TEXT, TrainWidget.shareMessage(snapshot, trains.get(0)));
      startActivity(Intent.createChooser(send, null));
    } catch (org.json.JSONException invalid) {
      // A malformed snapshot cannot be shared.
    } finally {
      TrainWidget.updateAll(this);
      finish();
    }
  }
}
